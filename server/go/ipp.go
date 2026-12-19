package main

import (
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	MsgPrintJob        byte = 10
	maxPrintBytes           = 50 * 1024 * 1024
	maxStoredPrintJobs      = 10
	ippPrinterName          = "X-Svelte"
)

// IPP operation IDs (RFC 8011 + CUPS extensions)
const (
	ippOpPrintJob             uint16 = 0x0002
	ippOpValidateJob          uint16 = 0x0004
	ippOpCreateJob            uint16 = 0x0005
	ippOpSendDocument         uint16 = 0x0006
	ippOpCancelJob            uint16 = 0x0008
	ippOpGetJobAttributes     uint16 = 0x0009
	ippOpGetJobs              uint16 = 0x000A
	ippOpGetPrinterAttributes uint16 = 0x000B
	ippOpCupsGetDefault       uint16 = 0x4001
	ippOpCupsGetPrinters      uint16 = 0x4002
)

// IPP status codes
const (
	ippStatusOK                  uint16 = 0x0000
	ippStatusBadRequest          uint16 = 0x0400
	ippStatusNotFound            uint16 = 0x0406
	ippStatusFormatNotSupported  uint16 = 0x040A
	ippStatusOpNotSupported      uint16 = 0x0501
	ippStatusInternalServerError uint16 = 0x0500
)

// IPP delimiter and value tags (RFC 8010)
const (
	ippTagOperation   byte = 0x01
	ippTagJob         byte = 0x02
	ippTagEnd         byte = 0x03
	ippTagPrinter     byte = 0x04
	ippTagInteger     byte = 0x21
	ippTagBoolean     byte = 0x22
	ippTagEnum        byte = 0x23
	ippTagRange       byte = 0x33
	ippTagText        byte = 0x41
	ippTagName        byte = 0x42
	ippTagKeyword     byte = 0x44
	ippTagURI         byte = 0x45
	ippTagCharset     byte = 0x47
	ippTagLanguage    byte = 0x48
	ippTagMimeMedia   byte = 0x49
)

type printJob struct {
	ID        string
	NumericID int32
	Title     string
	PDF       []byte
	CreatedAt time.Time
}

type printStore struct {
	mu      sync.Mutex
	order   []string
	jobs    map[string]*printJob
	pending map[int32]string // Create-Job numeric ID -> job title
	nextNum atomic.Int32
	started time.Time
}

func newPrintStore() *printStore {
	return &printStore{
		jobs:    make(map[string]*printJob),
		pending: make(map[int32]string),
		started: time.Now(),
	}
}

func (s *printStore) createPending(title string) int32 {
	numID := s.nextNum.Add(1)
	if title == "" {
		title = fmt.Sprintf("Document %d", numID)
	}
	s.mu.Lock()
	s.pending[numID] = title
	s.mu.Unlock()
	return numID
}

func (s *printStore) takePendingTitle(numID int32, fallback string) string {
	s.mu.Lock()
	title, ok := s.pending[numID]
	delete(s.pending, numID)
	s.mu.Unlock()
	if ok && title != "" {
		return title
	}
	if fallback != "" {
		return fallback
	}
	return fmt.Sprintf("Document %d", numID)
}

func (s *printStore) add(numID int32, title string, pdf []byte) *printJob {
	if numID <= 0 {
		numID = s.nextNum.Add(1)
	}
	if title == "" {
		title = fmt.Sprintf("Document %d", numID)
	}
	rawID := make([]byte, 12)
	if _, err := rand.Read(rawID); err != nil {
		binary.BigEndian.PutUint64(rawID[:8], uint64(time.Now().UnixNano()))
	}
	id := hex.EncodeToString(rawID)
	job := &printJob{
		ID:        id,
		NumericID: numID,
		Title:     title,
		PDF:       pdf,
		CreatedAt: time.Now(),
	}

	s.mu.Lock()
	s.jobs[id] = job
	s.order = append(s.order, id)
	for len(s.order) > maxStoredPrintJobs {
		evict := s.order[0]
		s.order = s.order[1:]
		delete(s.jobs, evict)
	}
	s.mu.Unlock()
	return job
}

func (s *printStore) get(id string) *printJob {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.jobs[id]
}

func (s *printStore) clear() {
	s.mu.Lock()
	s.jobs = make(map[string]*printJob)
	s.order = nil
	s.pending = make(map[int32]string)
	s.mu.Unlock()
}

var printerStore = newPrintStore()

type ippRequest struct {
	Major      byte
	Minor      byte
	OpID       uint16
	ReqID      uint32
	JobName    string
	DocFormat  string
	JobID      int32
	DocData    []byte
}

func parseIPPRequest(raw []byte) (*ippRequest, error) {
	if len(raw) < 9 {
		return nil, fmt.Errorf("ipp request too short (%d bytes)", len(raw))
	}
	req := &ippRequest{
		Major: raw[0],
		Minor: raw[1],
		OpID:  binary.BigEndian.Uint16(raw[2:4]),
		ReqID: binary.BigEndian.Uint32(raw[4:8]),
	}
	pos := 8
	lastName := ""
	for pos < len(raw) {
		tag := raw[pos]
		pos++
		if tag == ippTagEnd {
			req.DocData = raw[pos:]
			return req, nil
		}
		// Group delimiter tags (0x00..0x0f) carry no name/value
		if tag <= 0x0f {
			lastName = ""
			continue
		}
		if pos+2 > len(raw) {
			return nil, fmt.Errorf("truncated attribute name length")
		}
		nameLen := int(binary.BigEndian.Uint16(raw[pos : pos+2]))
		pos += 2
		if pos+nameLen+2 > len(raw) {
			return nil, fmt.Errorf("truncated attribute name")
		}
		name := string(raw[pos : pos+nameLen])
		pos += nameLen
		if name != "" {
			lastName = name
		} else {
			name = lastName
		}
		valLen := int(binary.BigEndian.Uint16(raw[pos : pos+2]))
		pos += 2
		if pos+valLen > len(raw) {
			return nil, fmt.Errorf("truncated attribute value")
		}
		val := raw[pos : pos+valLen]
		pos += valLen

		switch name {
		case "job-name":
			if req.JobName == "" {
				req.JobName = string(val)
			}
		case "document-format":
			if req.DocFormat == "" {
				req.DocFormat = string(val)
			}
		case "job-id":
			if len(val) == 4 {
				req.JobID = int32(binary.BigEndian.Uint32(val))
			}
		}
	}
	return nil, fmt.Errorf("missing IPP end-of-attributes tag")
}

type ippWriter struct {
	buf bytes.Buffer
}

func newIPPResponse(major, minor byte, status uint16, reqID uint32) *ippWriter {
	if major < 1 || major > 2 {
		major, minor = 2, 0
	}
	w := &ippWriter{}
	w.buf.WriteByte(major)
	w.buf.WriteByte(minor)
	_ = binary.Write(&w.buf, binary.BigEndian, status)
	_ = binary.Write(&w.buf, binary.BigEndian, reqID)
	w.group(ippTagOperation)
	w.str(ippTagCharset, "attributes-charset", "utf-8")
	w.str(ippTagLanguage, "attributes-natural-language", "en")
	return w
}

func (w *ippWriter) group(tag byte) {
	w.buf.WriteByte(tag)
}

func (w *ippWriter) rawAttr(tag byte, name string, val []byte) {
	w.buf.WriteByte(tag)
	_ = binary.Write(&w.buf, binary.BigEndian, uint16(len(name)))
	w.buf.WriteString(name)
	_ = binary.Write(&w.buf, binary.BigEndian, uint16(len(val)))
	w.buf.Write(val)
}

func (w *ippWriter) str(tag byte, name, val string) {
	w.rawAttr(tag, name, []byte(val))
}

func (w *ippWriter) strList(tag byte, name string, vals ...string) {
	for i, v := range vals {
		n := name
		if i > 0 {
			n = ""
		}
		w.str(tag, n, v)
	}
}

func (w *ippWriter) int32(tag byte, name string, val int32) {
	var b [4]byte
	binary.BigEndian.PutUint32(b[:], uint32(val))
	w.rawAttr(tag, name, b[:])
}

func (w *ippWriter) enumList(name string, vals ...uint16) {
	for i, v := range vals {
		n := name
		if i > 0 {
			n = ""
		}
		w.int32(ippTagEnum, n, int32(v))
	}
}

func (w *ippWriter) boolAttr(name string, val bool) {
	b := byte(0)
	if val {
		b = 1
	}
	w.rawAttr(ippTagBoolean, name, []byte{b})
}

func (w *ippWriter) rangeAttr(name string, low, high int32) {
	var b [8]byte
	binary.BigEndian.PutUint32(b[0:4], uint32(low))
	binary.BigEndian.PutUint32(b[4:8], uint32(high))
	w.rawAttr(ippTagRange, name, b[:])
}

func (w *ippWriter) bytes() []byte {
	w.buf.WriteByte(ippTagEnd)
	return w.buf.Bytes()
}

func writePrinterAttrs(w *ippWriter, host string) {
	printerURI := fmt.Sprintf("ipp://%s/printers/%s", host, ippPrinterName)
	uptime := int32(time.Since(printerStore.started).Seconds())
	if uptime < 1 {
		uptime = 1
	}
	w.group(ippTagPrinter)
	w.str(ippTagURI, "printer-uri-supported", printerURI)
	w.str(ippTagKeyword, "uri-authentication-supported", "none")
	w.str(ippTagKeyword, "uri-security-supported", "none")
	w.str(ippTagName, "printer-name", ippPrinterName)
	w.str(ippTagText, "printer-info", "X-Svelte Browser Printer")
	w.str(ippTagText, "printer-location", "Browser")
	w.str(ippTagText, "printer-make-and-model", "X-Svelte Virtual PDF Printer")
	w.int32(ippTagEnum, "printer-state", 3) // idle
	w.str(ippTagKeyword, "printer-state-reasons", "none")
	w.boolAttr("printer-is-accepting-jobs", true)
	w.int32(ippTagInteger, "printer-type", 0x0000100C) // color + duplex + local PDF printer
	w.int32(ippTagInteger, "queued-job-count", 0)
	w.strList(ippTagKeyword, "ipp-versions-supported", "1.1", "2.0")
	w.enumList("operations-supported",
		ippOpPrintJob, ippOpValidateJob, ippOpCreateJob, ippOpSendDocument,
		ippOpCancelJob, ippOpGetJobAttributes, ippOpGetJobs, ippOpGetPrinterAttributes,
		ippOpCupsGetDefault, ippOpCupsGetPrinters,
	)
	w.str(ippTagMimeMedia, "document-format-default", "application/pdf")
	w.strList(ippTagMimeMedia, "document-format-supported",
		"application/pdf", "application/postscript", "application/vnd.cups-postscript", "application/octet-stream", "text/plain",
	)
	w.str(ippTagCharset, "charset-configured", "utf-8")
	w.str(ippTagCharset, "charset-supported", "utf-8")
	w.str(ippTagLanguage, "natural-language-configured", "en")
	w.str(ippTagLanguage, "generated-natural-language-supported", "en")
	w.str(ippTagKeyword, "pdl-override-supported", "attempted")
	w.str(ippTagKeyword, "compression-supported", "none")
	w.boolAttr("color-supported", true)
	w.boolAttr("multiple-document-jobs-supported", false)
	w.str(ippTagKeyword, "media-default", "iso_a4_210x297mm")
	w.strList(ippTagKeyword, "media-supported", "iso_a4_210x297mm", "na_letter_8.5x11in")
	w.int32(ippTagInteger, "copies-default", 1)
	w.rangeAttr("copies-supported", 1, 99)
	w.str(ippTagKeyword, "sides-default", "one-sided")
	w.strList(ippTagKeyword, "sides-supported", "one-sided", "two-sided-long-edge", "two-sided-short-edge")
	w.strList(ippTagKeyword, "job-creation-attributes-supported",
		"copies", "media", "sides", "document-format", "job-name",
	)
	w.int32(ippTagInteger, "printer-up-time", uptime)
}

const virtualPrinterPPD = `*PPD-Adobe: "4.3"
*FormatVersion: "4.3"
*FileVersion: "1.0"
*LanguageVersion: English
*LanguageEncoding: ISOLatin1
*PCFileName: "XSVELTE.PPD"
*Manufacturer: "X-Svelte"
*Product: "(X-Svelte Browser Printer)"
*ModelName: "X-Svelte Browser Printer"
*ShortNickName: "X-Svelte Browser Printer"
*NickName: "X-Svelte Browser Printer (PDF)"
*PSVersion: "(3010.000) 0"
*LanguageLevel: "3"
*ColorDevice: True
*DefaultColorSpace: RGB
*FileSystem: False
*Throughput: "100"
*TTRasterizer: Type42
*cupsVersion: 2.4
*cupsManualCopies: False
*cupsFilter2: "application/pdf application/pdf 0 -"
*OpenUI *PageSize/Media Size: PickOne
*OrderDependency: 10 AnySetup *PageSize
*DefaultPageSize: A4
*PageSize A4/A4: "<</PageSize[595 842]>>setpagedevice"
*PageSize Letter/US Letter: "<</PageSize[612 792]>>setpagedevice"
*CloseUI: *PageSize
*OpenUI *PageRegion/Media Size: PickOne
*OrderDependency: 10 AnySetup *PageRegion
*DefaultPageRegion: A4
*PageRegion A4/A4: "<</PageSize[595 842]>>setpagedevice"
*PageRegion Letter/US Letter: "<</PageSize[612 792]>>setpagedevice"
*CloseUI: *PageRegion
*DefaultImageableArea: A4
*ImageableArea A4/A4: "18 18 577 824"
*ImageableArea Letter/US Letter: "18 18 594 774"
*DefaultPaperDimension: A4
*PaperDimension A4/A4: "595 842"
*PaperDimension Letter/US Letter: "612 792"
*OpenUI *Duplex/2-Sided Printing: PickOne
*OrderDependency: 10 AnySetup *Duplex
*DefaultDuplex: None
*Duplex None/Off: "<</Duplex false>>setpagedevice"
*Duplex DuplexNoTumble/Long-Edge Binding: "<</Duplex true /Tumble false>>setpagedevice"
*Duplex DuplexTumble/Short-Edge Binding: "<</Duplex true /Tumble true>>setpagedevice"
*CloseUI: *Duplex
*OpenUI *Resolution/Resolution: PickOne
*OrderDependency: 10 AnySetup *Resolution
*DefaultResolution: 300dpi
*Resolution 300dpi/300 DPI: "<</HWResolution[300 300]>>setpagedevice"
*CloseUI: *Resolution
*DefaultFont: Helvetica
*Font Courier: Standard "(001.004S)" Standard ROM
*Font Helvetica: Standard "(001.006S)" Standard ROM
*Font Times-Roman: Standard "(001.007S)" Standard ROM
`

func normalizeToPDF(data []byte, format string) ([]byte, error) {
	if len(data) == 0 {
		return nil, fmt.Errorf("empty print document")
	}
	if bytes.HasPrefix(data, []byte("%PDF-")) {
		return data, nil
	}
	// Strip PJL header if PDF starts inside first 1 KB
	head := data
	if len(head) > 1024 {
		head = head[:1024]
	}
	if idx := bytes.Index(head, []byte("%PDF-")); idx > 0 {
		return data[idx:], nil
	}
	// PostScript -> PDF via Ghostscript if installed
	if bytes.HasPrefix(data, []byte("%!PS")) || strings.Contains(strings.ToLower(format), "postscript") {
		if gsPath, err := exec.LookPath("gs"); err == nil {
			cmd := exec.Command(gsPath, "-q", "-dNOPAUSE", "-dBATCH", "-dSAFER", "-sDEVICE=pdfwrite", "-sOutputFile=-", "-")
			cmd.Stdin = bytes.NewReader(data)
			var out, errBuf bytes.Buffer
			cmd.Stdout = &out
			cmd.Stderr = &errBuf
			if err := cmd.Run(); err != nil {
				return nil, fmt.Errorf("gs ps2pdf failed: %v (%s)", err, strings.TrimSpace(errBuf.String()))
			}
			if bytes.HasPrefix(out.Bytes(), []byte("%PDF-")) {
				return out.Bytes(), nil
			}
		}
		return nil, fmt.Errorf("PostScript print job requires ghostscript (gs) or a PDF-capable client")
	}
	// Plain text fallback -> minimal valid PDF using built-in Helvetica font
	if strings.HasPrefix(strings.ToLower(format), "text/") || isLikelyPlainText(head) {
		return wrapPlainTextAsPDF(string(data)), nil
	}
	return nil, fmt.Errorf("unsupported document format %q", format)
}

func isLikelyPlainText(sample []byte) bool {
	for _, b := range sample {
		if b == 0 || (b < 0x20 && b != '\n' && b != '\r' && b != '\t') {
			return false
		}
	}
	return true
}

func escapePDFText(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '\\' || r == '(' || r == ')':
			b.WriteByte('\\')
			b.WriteRune(r)
		case r >= 0x20 && r <= 0x7e:
			b.WriteRune(r)
		case r == '\t':
			b.WriteString("    ")
		default:
			b.WriteByte('?')
		}
	}
	return b.String()
}

func wrapPlainTextAsPDF(text string) []byte {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	lines := strings.Split(text, "\n")
	const linesPerPage = 54
	var pages []string
	for i := 0; i < len(lines); i += linesPerPage {
		end := i + linesPerPage
		if end > len(lines) {
			end = len(lines)
		}
		var stream strings.Builder
		stream.WriteString("BT\n/F1 11 Tf\n14 TL\n50 790 Td\n")
		for idx, line := range lines[i:end] {
			if idx > 0 {
				stream.WriteString("T*\n")
			}
			stream.WriteByte('(')
			stream.WriteString(escapePDFText(line))
			stream.WriteString(") Tj\n")
		}
		stream.WriteString("ET\n")
		pages = append(pages, stream.String())
	}
	if len(pages) == 0 {
		pages = []string{"BT\n/F1 11 Tf\n50 790 Td\n() Tj\nET\n"}
	}

	var pdf bytes.Buffer
	pdf.WriteString("%PDF-1.4\n")
	var offsets []int
	writeObj := func(id int, body string) {
		offsets = append(offsets, pdf.Len())
		fmt.Fprintf(&pdf, "%d 0 obj\n%s\nendobj\n", id, body)
	}

	// Object 1: Catalog, 2: Pages, 3: Font, then pairs of (Page, Content)
	pageIDs := make([]string, len(pages))
	for i := range pages {
		pageIDs[i] = fmt.Sprintf("%d 0 R", 4+i*2)
	}
	writeObj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	writeObj(2, fmt.Sprintf("<< /Type /Pages /Kids [%s] /Count %d >>", strings.Join(pageIDs, " "), len(pages)))
	writeObj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
	for i, stream := range pages {
		pageObjID := 4 + i*2
		contentObjID := pageObjID + 1
		writeObj(pageObjID, fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents %d 0 R >>", contentObjID))
		writeObj(contentObjID, fmt.Sprintf("<< /Length %d >>\nstream\n%sendstream", len(stream), stream))
	}

	xrefPos := pdf.Len()
	fmt.Fprintf(&pdf, "xref\n0 %d\n0000000000 65535 f \n", len(offsets)+1)
	for _, off := range offsets {
		fmt.Fprintf(&pdf, "%010d 00000 n \n", off)
	}
	fmt.Fprintf(&pdf, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(offsets)+1, xrefPos)
	return pdf.Bytes()
}

func (h *Hub) notifyPrintJob(job *printJob) {
	payload, err := json.Marshal(struct {
		ID    string `json:"id"`
		Title string `json:"title"`
		URL   string `json:"url"`
		Bytes int    `json:"bytes"`
	}{
		ID:    job.ID,
		Title: job.Title,
		URL:   "/api/print/" + job.ID,
		Bytes: len(job.PDF),
	})
	if err != nil {
		return
	}
	pkt := make([]byte, 1+len(payload))
	pkt[0] = MsgPrintJob
	copy(pkt[1:], payload)
	h.broadcastEphemeral(pkt)
}

func handleIPP(w http.ResponseWriter, r *http.Request) {
	// Serve PPD for GTK3/LibreOffice/CUPS printer capabilities
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		if strings.HasSuffix(r.URL.Path, ".ppd") {
			w.Header().Set("Content-Type", "application/vnd.cups-ppd")
			if r.Method == http.MethodGet {
				_, _ = io.WriteString(w, virtualPrinterPPD)
			}
			return
		}
		w.Header().Set("Content-Type", "text/plain")
		_, _ = io.WriteString(w, "X-Svelte Virtual IPP Printer\n")
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxPrintBytes+64*1024)
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, "failed to read IPP request", http.StatusRequestEntityTooLarge)
		return
	}
	req, err := parseIPPRequest(raw)
	if err != nil {
		resp := newIPPResponse(2, 0, ippStatusBadRequest, 1)
		w.Header().Set("Content-Type", "application/ipp")
		_, _ = w.Write(resp.bytes())
		return
	}

	host := r.Host
	if host == "" {
		host = "127.0.0.1:6631"
	}

	var resp *ippWriter
	switch req.OpID {
	case ippOpCupsGetPrinters, ippOpCupsGetDefault, ippOpGetPrinterAttributes:
		resp = newIPPResponse(req.Major, req.Minor, ippStatusOK, req.ReqID)
		writePrinterAttrs(resp, host)

	case ippOpValidateJob:
		resp = newIPPResponse(req.Major, req.Minor, ippStatusOK, req.ReqID)

	case ippOpCreateJob:
		numID := printerStore.createPending(req.JobName)
		resp = newIPPResponse(req.Major, req.Minor, ippStatusOK, req.ReqID)
		resp.group(ippTagJob)
		resp.str(ippTagURI, "job-uri", fmt.Sprintf("ipp://%s/jobs/%d", host, numID))
		resp.int32(ippTagInteger, "job-id", numID)
		resp.int32(ippTagEnum, "job-state", 4) // pending-held until Send-Document
		resp.str(ippTagKeyword, "job-state-reasons", "job-incoming")

	case ippOpPrintJob, ippOpSendDocument:
		numID := req.JobID
		title := req.JobName
		if req.OpID == ippOpSendDocument && numID > 0 {
			title = printerStore.takePendingTitle(numID, title)
		}
		pdf, convErr := normalizeToPDF(req.DocData, req.DocFormat)
		if convErr != nil {
			log.Printf("[IPP] Rejected print job %q (%s, %d bytes): %v", title, req.DocFormat, len(req.DocData), convErr)
			resp = newIPPResponse(req.Major, req.Minor, ippStatusFormatNotSupported, req.ReqID)
			resp.str(ippTagText, "status-message", convErr.Error())
		} else {
			job := printerStore.add(numID, title, pdf)
			log.Printf("[IPP] Queued browser print job #%d %q (%d bytes PDF)", job.NumericID, job.Title, len(job.PDF))
			hub.notifyPrintJob(job)
			resp = newIPPResponse(req.Major, req.Minor, ippStatusOK, req.ReqID)
			resp.group(ippTagJob)
			resp.str(ippTagURI, "job-uri", fmt.Sprintf("ipp://%s/jobs/%d", host, job.NumericID))
			resp.int32(ippTagInteger, "job-id", job.NumericID)
			resp.int32(ippTagEnum, "job-state", 9) // completed
			resp.str(ippTagKeyword, "job-state-reasons", "job-completed-successfully")
		}

	case ippOpGetJobAttributes:
		numID := req.JobID
		if numID <= 0 {
			numID = 1
		}
		resp = newIPPResponse(req.Major, req.Minor, ippStatusOK, req.ReqID)
		resp.group(ippTagJob)
		resp.str(ippTagURI, "job-uri", fmt.Sprintf("ipp://%s/jobs/%d", host, numID))
		resp.int32(ippTagInteger, "job-id", numID)
		resp.int32(ippTagEnum, "job-state", 9) // completed
		resp.str(ippTagKeyword, "job-state-reasons", "job-completed-successfully")

	case ippOpGetJobs, ippOpCancelJob:
		resp = newIPPResponse(req.Major, req.Minor, ippStatusOK, req.ReqID)

	default:
		log.Printf("[IPP] Unsupported operation 0x%04x", req.OpID)
		resp = newIPPResponse(req.Major, req.Minor, ippStatusOpNotSupported, req.ReqID)
	}

	w.Header().Set("Content-Type", "application/ipp")
	_, _ = w.Write(resp.bytes())
}

func registerPrintRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/api/print/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if !checkSameOriginAPI(r) {
			http.Error(w, "forbidden origin", http.StatusForbidden)
			return
		}
		hub.mu.RLock()
		owner := hub.ownerSessionID
		hub.mu.RUnlock()
		if owner != "" && readSessionCookie(r) != owner {
			http.Error(w, "forbidden session", http.StatusForbidden)
			return
		}

		id := strings.TrimPrefix(r.URL.Path, "/api/print/")
		if id == "" || strings.Contains(id, "/") {
			http.Error(w, "invalid job id", http.StatusBadRequest)
			return
		}
		job := printerStore.get(id)
		if job == nil {
			http.Error(w, "print job not found", http.StatusNotFound)
			return
		}
		safeName := strings.Map(func(c rune) rune {
			if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == ' ' {
				return c
			}
			return '_'
		}, job.Title)
		if safeName == "" {
			safeName = "document"
		}
		if !strings.HasSuffix(strings.ToLower(safeName), ".pdf") {
			safeName += ".pdf"
		}
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`inline; filename=%q`, safeName))
		w.Header().Set("Content-Length", strconv.Itoa(len(job.PDF)))
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		if r.Method == http.MethodGet {
			_, _ = w.Write(job.PDF)
		}
	})
}

func startIPPServer(addr string) {
	srv := &http.Server{
		Addr:              addr,
		Handler:           http.HandlerFunc(handleIPP),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		log.Printf("[IPP] Virtual PDF printer listening on http://%s (CUPS_SERVER=%s)", addr, addr)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Printf("[IPP] Server error: %v", err)
		}
	}()
}
