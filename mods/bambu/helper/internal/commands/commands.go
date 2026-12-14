package commands

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
)

// Kind is the action a Command belongs to.
type Kind string

const (
	Pause   Kind = "pause"
	Resume  Kind = "resume"
	Stop    Kind = "stop"
	Temp    Kind = "temp"
	AMSSlot Kind = "ams_slot"
	Print   Kind = "print"
)

// Command is one MQTT request payload. Its fields are unexported: only the builders below make one.
type Command struct {
	kind Kind
	name string
	seq  string
	body []byte
}

func (c Command) Kind() Kind      { return c.kind }
func (c Command) Name() string    { return c.name }
func (c Command) Seq() string     { return c.seq }
func (c Command) Payload() []byte { return append([]byte(nil), c.body...) }

func build(k Kind, name, seq string, fields any) (Command, error) {
	if seq == "" {
		return Command{}, errors.New("a command needs a sequence id")
	}
	b, err := json.Marshal(map[string]any{"print": fields})
	if err != nil {
		return Command{}, err
	}
	return Command{kind: k, name: name, seq: seq, body: b}, nil
}

type simple struct {
	Seq     string `json:"sequence_id"`
	Command string `json:"command"`
	Param   string `json:"param"`
}

// Control builds pause, resume or stop.
func Control(k Kind, seq string) (Command, error) {
	var name string
	switch k {
	case Pause:
		name = cmdPause
	case Resume:
		name = cmdResume
	case Stop:
		name = cmdStop
	default:
		return Command{}, fmt.Errorf("%q is not a control action", k)
	}
	return build(k, name, seq, simple{Seq: seq, Command: name, Param: ""})
}

// Hard limits of the spec (section 7): nothing above is ever sent, whatever the filament.
const (
	HardNozzleMax = 300
	HardBedMax    = 110
)

// Range is a filament's nozzle range, from nozzle_temperature_range_low and _high of its preset.
type Range struct{ Lo, Hi int }

// Bound says which limits applied to a temperature request: shown in the recap.
type Bound struct {
	Source string `json:"source"` // "preset" or "hard"
	Lo     int    `json:"lo"`
	Hi     int    `json:"hi"`
}

var ErrBounds = errors.New("temperature out of bounds")

// CheckTemp validates a target ("nozzle" or "bed") and a value in degrees. 0 switches the heater off and always passes.
// With a filament range (nozzle only) the value must sit inside it; otherwise only the hard limits apply.
func CheckTemp(target string, celsius int, preset *Range) (Bound, error) {
	var hard int
	switch target {
	case "nozzle":
		hard = HardNozzleMax
	case "bed":
		hard = HardBedMax
	default:
		return Bound{}, errors.New("target is nozzle or bed")
	}
	b := Bound{Source: "hard", Lo: 0, Hi: hard}
	if target == "nozzle" && preset != nil && preset.Lo > 0 && preset.Lo <= preset.Hi && preset.Hi <= HardNozzleMax {
		b = Bound{Source: "preset", Lo: preset.Lo, Hi: preset.Hi}
	}
	if celsius < 0 || celsius > hard || (celsius != 0 && (celsius < b.Lo || celsius > b.Hi)) {
		return b, fmt.Errorf("%w: %s accepts 0 (off) or %d to %d", ErrBounds, target, b.Lo, b.Hi)
	}
	return b, nil
}

// SetTemp builds the gcode line that sets a heater target. It runs CheckTemp itself: no way around the bounds.
func SetTemp(seq, target string, celsius int, preset *Range) (Command, error) {
	if _, err := CheckTemp(target, celsius, preset); err != nil {
		return Command{}, err
	}
	g := "M104"
	if target == "bed" {
		g = "M140"
	}
	return build(Temp, cmdGcode, seq, simple{Seq: seq, Command: cmdGcode, Param: fmt.Sprintf("%s S%d\n", g, celsius)})
}

// SlotParams is the spool setting of one AMS slot.
type SlotParams struct {
	Global      int    // ams.id*4+local, or 254 for the external spool
	TrayInfoIdx string // the filament preset's id, e.g. GFA00
	TrayType    string // PLA, PETG...
	Color       string // RRGGBB or RRGGBBAA
	TempMin     int
	TempMax     int
}

var (
	reIdx   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,16}$`)
	reType  = regexp.MustCompile(`^[A-Za-z0-9+ -]{1,16}$`)
	reColor = regexp.MustCompile(`^[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$`)
)

// SlotAddress turns a global slot index into the (ams_id, tray_id) pair of the wire. AMS HT (ids from 128) is not
// supported until its addressing is captured.
func SlotAddress(global int) (amsID, trayID int, err error) {
	switch {
	case global == 254:
		return externalAMSID, externalTrayID, nil
	case global >= 0 && global < 128:
		return global / 4, global % 4, nil
	}
	return 0, 0, errors.New("this slot index is not supported")
}

// NormColor returns RRGGBBAA in capitals.
func NormColor(c string) (string, bool) {
	if !reColor.MatchString(c) {
		return "", false
	}
	c = strings.ToUpper(c)
	if len(c) == 6 {
		c += "FF"
	}
	return c, true
}

type slotWire struct {
	Seq         string `json:"sequence_id"`
	Command     string `json:"command"`
	AMSID       int    `json:"ams_id"`
	TrayID      int    `json:"tray_id"`
	TrayInfoIdx string `json:"tray_info_idx"`
	TrayColor   string `json:"tray_color"`
	TempMin     int    `json:"nozzle_temp_min"`
	TempMax     int    `json:"nozzle_temp_max"`
	TrayType    string `json:"tray_type"`
}

// SetSlot builds the AMS spool setting. It does not move any filament.
func SetSlot(seq string, p SlotParams) (Command, error) {
	ams, tray, err := SlotAddress(p.Global)
	if err != nil {
		return Command{}, err
	}
	col, ok := NormColor(p.Color)
	if !ok || !reIdx.MatchString(p.TrayInfoIdx) || !reType.MatchString(p.TrayType) {
		return Command{}, errors.New("slot setting: bad color, filament id or type")
	}
	if p.TempMin <= 0 || p.TempMin > p.TempMax || p.TempMax > HardNozzleMax {
		return Command{}, fmt.Errorf("%w: nozzle range %d to %d", ErrBounds, p.TempMin, p.TempMax)
	}
	return build(AMSSlot, cmdAMS, seq, slotWire{Seq: seq, Command: cmdAMS, AMSID: ams, TrayID: tray,
		TrayInfoIdx: p.TrayInfoIdx, TrayColor: col, TempMin: p.TempMin, TempMax: p.TempMax, TrayType: p.TrayType})
}

// PrintParams is a print job already uploaded to the printer's storage.
type PrintParams struct {
	Plate       int    // 1-based plate of the 3MF
	FileName    string // the name chosen by the helper on the printer, [A-Za-z0-9._-]+.3mf
	SubtaskName string // shown on the printer screen
	UseAMS      bool
	AMSMapping  []int // index = filament id - 1, value = global slot, -1 for unused
}

var reFile = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,60}\.3mf$`)

type printWire struct {
	Seq         string `json:"sequence_id"`
	Command     string `json:"command"`
	Param       string `json:"param"`
	ProjectID   string `json:"project_id"`
	ProfileID   string `json:"profile_id"`
	TaskID      string `json:"task_id"`
	SubtaskID   string `json:"subtask_id"`
	SubtaskName string `json:"subtask_name"`
	URL         string `json:"url"`
	MD5         string `json:"md5"`
	Timelapse   bool   `json:"timelapse"`
	BedType     string `json:"bed_type"`
	BedLevel    bool   `json:"bed_leveling"`
	FlowCali    bool   `json:"flow_cali"`
	VibCali     bool   `json:"vibration_cali"`
	LayerInsp   bool   `json:"layer_inspect"`
	UseAMS      bool   `json:"use_ams"`
	AMSMapping  []int  `json:"ams_mapping"`
}

// StartPrint builds project_file.
func StartPrint(seq string, p PrintParams) (Command, error) {
	if p.Plate < 1 || p.Plate > 999 || !reFile.MatchString(p.FileName) {
		return Command{}, errors.New("print: bad plate or file name")
	}
	if len(p.AMSMapping) > 32 {
		return Command{}, errors.New("print: too many filaments")
	}
	for _, g := range p.AMSMapping {
		if g != -1 && g != 254 && (g < 0 || g >= 128) {
			return Command{}, errors.New("print: bad slot in ams_mapping")
		}
	}
	m := p.AMSMapping
	if m == nil {
		m = []int{}
	}
	name := p.SubtaskName
	if len([]rune(name)) > 80 || strings.ContainsFunc(name, unicode.IsControl) {
		return Command{}, errors.New("print: bad subtask name")
	}
	return build(Print, cmdProject, seq, printWire{
		Seq: seq, Command: cmdProject, Param: fmt.Sprintf(plateParamFormat, p.Plate),
		ProjectID: "0", ProfileID: "0", TaskID: "0", SubtaskID: "0", SubtaskName: name,
		URL: storageURLPrefix + p.FileName, BedType: bedType, BedLevel: true, FlowCali: true, VibCali: true, LayerInsp: true,
		UseAMS: p.UseAMS, AMSMapping: m,
	})
}

// Ack is the printer's answer to a command, read from a report.
type Ack struct {
	Seq     string
	Command string
	Result  string
	Reason  string
	ErrCode int64 // the numeric err_code of a refusal that carries no result, 0 when absent
}

// ParseAck reads the "print" object of a report. ok is false when it is not an answer to a command. An answer has a
// sequence id, a command and either a result or a numeric non-zero err_code (a firmware refusal comes with the
// err_code only, no result and no reason).
func ParseAck(print map[string]any) (Ack, bool) {
	seq, _ := print["sequence_id"].(string)
	cmd, _ := print["command"].(string)
	res, _ := print["result"].(string)
	var code int64
	if f, ok := print["err_code"].(float64); ok && f == float64(int64(f)) && f > 0 && f < 1<<53 {
		code = int64(f)
	}
	if seq == "" || cmd == "" || (res == "" && code == 0) {
		return Ack{}, false
	}
	reason, _ := print["reason"].(string)
	return Ack{Seq: seq, Command: cmd, Result: res, Reason: reason, ErrCode: code}, true
}

// OK is true for a success without an error code: a non-zero err_code is a failure even next to a success result.
// Confirmed on hardware (C7 capture): success acks carry no err_code, so requiring it to be absent loses nothing.
func (a Ack) OK() bool { return a.Result == resultOK && a.ErrCode == 0 }

// FirmwareRefusal is true for a failure that reads as "commands are refused until developer mode is on": the known
// err_code first, the reason text as a fallback.
func (a Ack) FirmwareRefusal() bool {
	if a.OK() {
		return false
	}
	if a.ErrCode == errCodeDevModeOff {
		return true
	}
	r := strings.ToLower(a.Reason)
	for _, m := range refusalMarkers {
		if strings.Contains(r, m) {
			return true
		}
	}
	return false
}
