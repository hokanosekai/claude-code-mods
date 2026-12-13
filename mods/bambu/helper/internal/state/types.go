// Package state merges partial MQTT reports and normalizes them into the mod's PrinterState.
package state

type Temp struct {
	Current *float64 `json:"current"`
	Target  *float64 `json:"target"`
}

type Slot struct {
	Global   int      `json:"global"`
	Local    int      `json:"local"`
	Empty    bool     `json:"empty"`
	Type     *string  `json:"type"`
	Brand    *string  `json:"brand"`
	Color    *string  `json:"color"`
	Remain   *float64 `json:"remain"`
	PresetID *string  `json:"presetId"`
}

type AMS struct {
	ID            int      `json:"id"`
	HumidityLevel *float64 `json:"humidityLevel"`
	HumidityPct   *float64 `json:"humidityPct"`
	Temp          *float64 `json:"temp"`
	Slots         []Slot   `json:"slots"`
}

type ActiveSlot struct {
	Kind   string `json:"kind"` // ams | external | none
	Global *int   `json:"global,omitempty"`
}

type Job struct {
	State        string   `json:"state"`
	Percent      *float64 `json:"percent"`
	RemainingMin *float64 `json:"remainingMin"`
	Layer        *float64 `json:"layer"`
	TotalLayers  *float64 `json:"totalLayers"`
	File         *string  `json:"file"`
	Plate        *int     `json:"plate"`
}

type Temps struct {
	Nozzle  Temp     `json:"nozzle"`
	Bed     Temp     `json:"bed"`
	Chamber *float64 `json:"chamber"`
}

type Error struct {
	Code  string  `json:"code"`
	Label *string `json:"label"`
}

type Retry struct {
	Attempt     int   `json:"attempt"`
	NextRetryAt int64 `json:"nextRetryAt"`
}

type PrinterState struct {
	ID            string     `json:"id"`
	Serial4       string     `json:"serial4"`
	Model         string     `json:"model"`
	Connection    string     `json:"connection"`
	Commands      string     `json:"commands"`
	Retry         *Retry     `json:"retry"`
	LastMessageAt *int64     `json:"lastMessageAt"`
	Job           Job        `json:"job"`
	Temps         Temps      `json:"temps"`
	AMS           []AMS      `json:"ams"`
	External      *Slot      `json:"external"`
	ActiveSlot    ActiveSlot `json:"activeSlot"`
	Errors        []Error    `json:"errors"`
	Task          *struct{}  `json:"task"` // always null in plan A
}
