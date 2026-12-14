package threemf

import (
	"bytes"
	"errors"
	"fmt"
	"io"
)

// startScanMax bounds what is read of a plate's G-code: the start section is a few Kio, the first layer comes
// right after it.
const startScanMax = 4 << 20

var (
	filamentLoad = []byte("M620 S")
	firstLayer   = []byte(";LAYER_CHANGE")
)

// StartLoadsFilament reports whether a plate's G-code loads a filament before its first layer. The marker is a
// line starting with "M620 S" (the AMS filament switch the printer's own start G-code emits as
// "M620 S[initial_extruder]A", then "T[initial_extruder]", "M621 S..."), looked for before the first
// ";LAYER_CHANGE". The generic start G-code of fdm_machine_common has none, so a slice made with it never
// loads a filament. Only the first startScanMax bytes are read.
func StartLoadsFilament(path string, plate int, lim Limits) (bool, error) {
	a, err := Open(path, lim)
	if err != nil {
		return false, err
	}
	defer a.Close()
	name := fmt.Sprintf("Metadata/plate_%d.gcode", plate)
	zf, ok := a.files[name]
	if !ok {
		return false, fmt.Errorf("%w: no %s", ErrUnsafe, name)
	}
	rc, err := zf.Open()
	if err != nil {
		return false, err
	}
	defer rc.Close()
	b, err := io.ReadAll(io.LimitReader(rc, startScanMax))
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) {
		return false, err
	}
	if i := bytes.Index(b, firstLayer); i >= 0 {
		b = b[:i]
	}
	for _, line := range bytes.Split(b, []byte("\n")) {
		if bytes.HasPrefix(bytes.TrimLeft(line, " \t"), filamentLoad) {
			return true, nil
		}
	}
	return false, nil
}
