#!/usr/bin/env wish

wm title . "Tcl/Tk 8.6 Studio - X-Svelte"
wm geometry . 440x360
wm resizable . 0 0
. configure -bg "#1e1e2e"

# Title header
frame .header -bg "#181825" -padx 14 -pady 10
label .header.title -text "Tcl/Tk 8.6 on X-Svelte" -font "Helvetica 14 bold" -fg "#cdd6f4" -bg "#181825"
label .header.sub -text "Native X11 toolkit running inside Web Browser" -font "Helvetica 9" -fg "#a6adc8" -bg "#181825"
pack .header.title -anchor w
pack .header.sub -anchor w
pack .header -fill x

# Main container
frame .main -bg "#1e1e2e" -padx 16 -pady 12
pack .main -fill both -expand 1

# 1. Interactive Counter
frame .main.f1 -bg "#313244" -padx 10 -pady 8
set count 0
label .main.f1.lbl -text "Click Counter: 0" -font "Helvetica 11 bold" -fg "#89b4fa" -bg "#313244"
button .main.f1.btn -text "  + Increment  " -bg "#89b4fa" -fg "#11111b" -activebackground "#b4befe" -font "Helvetica 10 bold" -relief flat -command {
    incr count
    .main.f1.lbl configure -text "Click Counter: $count"
}
pack .main.f1.lbl -side left
pack .main.f1.btn -side right
pack .main.f1 -fill x -pady 6

# 2. Text Input & Live Echo
frame .main.f2 -bg "#313244" -padx 10 -pady 8
label .main.f2.prompt -text "Input text:" -fg "#cdd6f4" -bg "#313244" -font "Helvetica 10"
entry .main.f2.ent -textvariable input_val -bg "#1e1e2e" -fg "#a6e3a1" -insertbackground "#a6e3a1" -relief flat
set input_val "Hello from Tcl/Tk!"
label .main.f2.echo -textvariable input_val -fg "#f9e2af" -bg "#313244" -font "Helvetica 10 italic"
pack .main.f2.prompt -side left
pack .main.f2.ent -side left -padx 8 -fill x -expand 1
pack .main.f2.echo -side right
pack .main.f2 -fill x -pady 6

# 3. Canvas with interactive shape
frame .main.f3 -bg "#313244" -padx 10 -pady 8
label .main.f3.lbl -text "Vector Canvas:" -fg "#cdd6f4" -bg "#313244" -font "Helvetica 10"
canvas .main.f3.c -width 180 -height 60 -bg "#11111b" -highlightthickness 0
.main.f3.c create oval 10 10 50 50 -fill "#f38ba8" -outline "#eba0ac" -tags circ
.main.f3.c create text 100 25 -text "Tk Canvas" -fill "#cdd6f4" -font "Helvetica 11 bold"
.main.f3.c create line 65 30 170 30 -fill "#89b4fa" -width 2

button .main.f3.btn -text "Move Circle" -bg "#45475a" -fg "#cdd6f4" -relief flat -command {
    .main.f3.c move circ 10 0
    set bbox [.main.f3.c coords circ]
    if {[lindex $bbox 0] > 140} {
        .main.f3.c coords circ 10 10 50 50
    }
}
pack .main.f3.lbl -side left
pack .main.f3.c -side left -padx 8
pack .main.f3.btn -side right
pack .main.f3 -fill x -pady 6

# Bottom status bar & Quit button
frame .bottom -bg "#181825" -padx 14 -pady 8
label .bottom.ver -text "Tcl/Tk [info patchlevel] | DISPLAY=:10" -fg "#6c7086" -bg "#181825" -font "Helvetica 9"
button .bottom.quit -text "Close App" -bg "#f38ba8" -fg "#11111b" -activebackground "#eba0ac" -font "Helvetica 9 bold" -relief flat -command { exit }
pack .bottom.ver -side left
pack .bottom.quit -side right
pack .bottom -fill x -side bottom
