// Package commands builds the MQTT payloads the printer accepts and reads their acknowledgements. It is the only
// place that knows the wire format of a command: the names, the field names and their defaults all live in this
// file, so a correction after a capture on the real printer touches this file and the golden files, nothing else.
//
// A Command can only come out of a builder of this package. Nothing else in the helper holds the means to publish
// a payload: the bridge's Gateway takes a Command and nothing else.
package commands

// Wire names, as the community documentation gives them. Confirmed or corrected by the capture of Task C7.
const (
	cmdPause   = "pause"
	cmdResume  = "resume"
	cmdStop    = "stop"
	cmdGcode   = "gcode_line"
	cmdProject = "project_file"
	cmdAMS     = "ams_filament_setting"
)

// Defaults of project_file that the mod does not choose. Confirmed or corrected by the capture of Task C7.
const (
	storageURLPrefix = "ftp:///" // the X1 series takes "file:///sdcard/" instead (to settle on the real printer)
	plateParamFormat = "Metadata/plate_%d.gcode"
	bedType          = "auto"
)

// External spool: the addresses ams_filament_setting uses for it (and tray_now reports as 254).
const (
	externalAMSID  = 255
	externalTrayID = 254
)

// Result words and the reason fragments that mean "the firmware refuses commands without developer mode".
const resultOK = "success"

// errCodeDevModeOff is the err_code of the ack the printer sends, without result or reason, when it refuses a command
// because developer mode (LAN-only commands) is off: 0x05024007. Seen on P1S fw 01.10.00.00, developer mode off.
const errCodeDevModeOff = 0x05024007

// refusalMarkers are whole phrases, not stems: a reason that merely contains "verify" is not a developer-mode refusal.
var refusalMarkers = []string{"verify failed", "not authorized", "unauthorized", "authentication"}
