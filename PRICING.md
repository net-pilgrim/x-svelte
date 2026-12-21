# X-Svelte Licensing & Pricing

X-Svelte uses a simple, transparent dual-licensing model: **free under AGPL-3.0** for open-source and personal use, or **pay once per Kubernetes cluster** for commercial internal deployments—with **no per-user seat fees**, **no annual maintenance tax**, **dedicated OEM/ISV embedding options** for commercial SaaS & portals, and **pay-as-you-go hourly support** only when you need it.

---

## 1. Software Licenses

| Tier | Price | License | Scope & Included Rights |
| :--- | :--- | :--- | :--- |
| **Community** | **$0** | AGPL-3.0 | Full open-source X-Svelte stack for personal use, homelabs, evaluation, and AGPL-3.0-compliant deployments. |
| **Per-Cluster Perpetual** | **$499** *(one-time)* | Commercial | Perpetual commercial license (AGPL-3.0 exemption) for **1 production Kubernetes cluster** (plus up to 2 non-prod/dev/staging clusters), unlimited users & pods on that cluster, white-label UI/PWA & Web Components (`<x-svelte-display>` / `<x-svelte-shell>`) branding for internal portals, zero telemetry or phone-home license checks, and all `v1.x` minor/patch/security updates forever. |
| **Org-Wide Unlimited** | **$1,999** *(one-time)* | Commercial | Same commercial perpetual rights across **unlimited Kubernetes clusters** within a single legal organization. |
| **OEM / ISV Embedding** | **Custom** | Commercial OEM | Embed, white-label, and redistribute `<x-svelte-display>`, `<x-svelte-shell>` (`/x-svelte-elements.js`), and `x11-bridge` inside a commercial SaaS product, customer-facing web portal, or hardware appliance sold to third parties. |

### Which Tier Do I Need?
- **Internal tools / IT / engineering clusters:** Choose **Per-Cluster Perpetual** (`$499`) or **Org-Wide Unlimited** (`$1,999`) when running X-Svelte internally without wanting AGPL-3.0 network-copyleft obligations on your custom portal, wrapper, or white-labeled UI.
- **Commercial SaaS, ISVs, & appliances:** Choose **OEM / ISV Embedding** if you embed `<x-svelte-display>` / `<x-svelte-shell>` (see [docs/WEB_COMPONENTS.md](docs/WEB_COMPONENTS.md)) or bundle `x11-bridge` into a product offered to external customers.
- **Evaluation, homelabs, & open-source projects:** Start on **Community (`$0`, AGPL-3.0)**—every feature in the repository (Web Components, PulseAudio `/ws/audio`, ONLYOFFICE, Wine 11, IPP PDF printing, Zstd/JPEG acceleration) is included with zero artificial session caps.

### Licensing Rules
- **No per-user or per-container metering:** Run as many concurrent X-Svelte user pods on a licensed cluster as your hardware allows.
- **Dev & staging included:** Every licensed production cluster includes up to 2 non-production (dev/staging/QA) clusters at no extra charge.
- **Air-gapped & offline friendly:** Commercial licenses have no phone-home checks, expiry timers, or cloud dependencies.
- **Major-version upgrades:** A perpetual license covers all minor, patch, and security updates within its major version (`v1.x`) forever. When a new major version (`v2.0`) is released, existing license holders receive an optional **50% upgrade discount**—or can stay on `v1.x` indefinitely at no cost.

---

## 2. Hourly Support (Pay-As-You-Go)

Instead of charging a mandatory 20–25% annual support fee, support is billed strictly by the hour when you want hands-on engineering help.

| Support Option | Price | Effective Rate | Terms |
| :--- | :--- | :--- | :--- |
| **On-Demand Hourly** | **$175 / hr** | $175 / hr | 1-hour minimum; billed in 30-minute increments thereafter |
| **Prepaid 5-Hour Pack** | **$700** | $140 / hr *(20% off)* | Valid for 12 months from purchase |
| **Prepaid 10-Hour Pack** | **$1,250** | $125 / hr *(29% off)* | Valid for 12 months from purchase |
| **Urgent / After-Hours** | **1.5× rate** | $262.50 / hr | Optional same-day or weekend turnaround, by mutual agreement |

### What Hourly Support Covers
- Multi-tenant Kubernetes deployment, sticky WebSocket Ingress (`/ws` & `/ws/audio` on Traefik/Envoy/Nginx), PVC setup, and KEDA warm-pool tuning (see [MULTI_TENANT_ARCHITECTURE.md](docs/MULTI_TENANT_ARCHITECTURE.md))
- SSO / reverse-proxy authentication integration (OIDC, SAML, OAuth2 Proxy) and multi-host session routing
- Embedding & white-labeling `<x-svelte-display>` / `<x-svelte-shell>` inside React, Vue, Angular, or custom portals (see [WEB_COMPONENTS.md](docs/WEB_COMPONENTS.md))
- Onboarding and debugging specific legacy Linux X11, Qt/GTK/ONLYOFFICE, OpenGL/GLX, or Wine 11 Windows applications
- Custom `config.json` setup, PulseAudio/IPP tuning, and PWA packaging
- Priority bug fixes or sponsored X11 protocol/extension enhancements

> **Core bug reports:** General bugs in X-Svelte can always be reported on GitHub at no cost and are fixed in normal releases. Billable hours apply only when you want dedicated engineering time, guaranteed turnaround, or help with your specific infrastructure/apps.

---

## 3. Cost Comparison Snapshot

For a typical **50-user** organization running on a Kubernetes cluster over **3 years** *(software licensing only, excluding your own infrastructure)*:

| Platform | Typical Model | Estimated 3-Year License Cost |
| :--- | :--- | :--- |
| **X-Svelte (Per-Cluster Perpetual)** | $499 one-time + optional hourly support | **$499** *(+ hourly support only if needed)* |
| **Kasm Workspaces** | ~$10/user/mo self-hosted (+ optional support) | **$18,000+** |
| **Google Cameyo** | ~$10–$30/user/mo | **$18,000 – $54,000+** |

See [VS.md](VS.md) for a full technical comparison against Xpra, Google Cameyo, Amazon AppStream 2.0, Apache Guacamole, and Kasm Workspaces, and [README.md](README.md) for architecture and deployment details.
