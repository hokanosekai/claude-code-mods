package slicer

import (
	"encoding/json"
	"fmt"
	"io"

	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/safefile"
	"github.com/hokanosekai/claude-code-mods/mods/bambu/helper/internal/untrusted"
)

type PlateResult struct {
	Index   int       `json:"index"`
	TimeSec int       `json:"timeSec"`
	Grams   []float64 `json:"grams"` // per filament, in the order the slicer lists them
	Warning string    `json:"warning"`
}

type Result struct {
	Code    int           // the CLI's return_code, 0 on success
	Message string        // its error_string, cleaned
	Plates  []PlateResult // sliced plates
}

const maxResult = 1 << 20

// ReadResult parses the result.json the CLI writes in --outputdir (checked on 02.08.04.57: return_code,
// error_string, sliced_plates[].{id,total_predication,warning_message,filaments[].{id,total_used_g}}).
func ReadResult(path string) (*Result, error) {
	f, _, err := safefile.OpenRegular(path, maxResult)
	if err != nil {
		return nil, fmt.Errorf("result.json: %s", safefile.Reason(err, path))
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, maxResult+1))
	if err != nil {
		return nil, err
	}
	if len(b) > maxResult {
		return nil, fmt.Errorf("result.json over %d bytes", maxResult)
	}
	var raw struct {
		Code   int    `json:"return_code"`
		Msg    string `json:"error_string"`
		Plates []struct {
			ID        int     `json:"id"`
			Total     float64 `json:"total_predication"`
			Warning   string  `json:"warning_message"`
			Filaments []struct {
				ID    int     `json:"id"`
				Grams float64 `json:"total_used_g"`
			} `json:"filaments"`
		} `json:"sliced_plates"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return nil, fmt.Errorf("result.json: %w", err)
	}
	r := &Result{Code: raw.Code, Message: untrusted.Clean(raw.Msg, 200)}
	for i, p := range raw.Plates {
		if i >= 64 {
			break
		}
		pr := PlateResult{Index: p.ID, TimeSec: seconds(p.Total), Warning: untrusted.Clean(p.Warning, 200), Grams: []float64{}}
		for j, f := range p.Filaments {
			if j >= 64 {
				break
			}
			pr.Grams = append(pr.Grams, f.Grams)
		}
		r.Plates = append(r.Plates, pr)
	}
	return r, nil
}

// seconds rounds a predicted time and keeps it sane: a hostile or broken result.json cannot overflow an int.
func seconds(t float64) int {
	if !(t >= 0) { // negative or NaN
		return 0
	}
	if t > 1e8 { // over three years
		t = 1e8
	}
	return int(t + 0.5)
}
