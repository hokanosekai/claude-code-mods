package state

// Merge folds src into dst. Objects merge key by key. Arrays whose elements all carry an "id"
// merge element by element on that id (AMS units, trays); any other array replaces the old one.
func Merge(dst, src map[string]any) {
	for k, sv := range src {
		dv, ok := dst[k]
		if !ok {
			dst[k] = sv
			continue
		}
		switch s := sv.(type) {
		case map[string]any:
			if d, ok := dv.(map[string]any); ok {
				Merge(d, s)
				continue
			}
		case []any:
			if d, ok := dv.([]any); ok && allHaveID(d) && allHaveID(s) && len(s) > 0 {
				dst[k] = mergeByID(d, s)
				continue
			}
		}
		dst[k] = sv
	}
}

// allHaveID is true when every element is an object with a scalar "id" (string or number),
// so the id is hashable as a map key.
func allHaveID(a []any) bool {
	for _, v := range a {
		m, ok := v.(map[string]any)
		if !ok {
			return false
		}
		switch m["id"].(type) {
		case string, float64:
		default:
			return false
		}
	}
	return true
}

func mergeByID(dst, src []any) []any {
	out := make([]any, 0, len(dst))
	index := map[any]int{}
	for _, v := range dst {
		m := v.(map[string]any)
		index[m["id"]] = len(out)
		out = append(out, m)
	}
	for _, v := range src {
		m := v.(map[string]any)
		if i, ok := index[m["id"]]; ok {
			Merge(out[i].(map[string]any), m)
		} else {
			index[m["id"]] = len(out)
			out = append(out, m)
		}
	}
	return out
}
