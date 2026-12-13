package state

import "fmt"

// maxMerged caps an array built by id-merging, so a hostile or buggy stream cannot grow state.
const maxMerged = 64

// Merge folds src into dst. Objects merge key by key. Arrays whose elements carry an "id"
// merge element by element on that id (AMS units, trays); elements of src without an id are
// ignored in that case. Any other array replaces the old one. Values taken from src are
// deep-copied, so dst never aliases src.
func Merge(dst, src map[string]any) {
	for k, sv := range src {
		dv, ok := dst[k]
		if !ok {
			dst[k] = deepCopy(sv)
			continue
		}
		switch s := sv.(type) {
		case map[string]any:
			if d, ok := dv.(map[string]any); ok {
				Merge(d, s)
				continue
			}
		case []any:
			if d, ok := dv.([]any); ok && allHaveID(d) && anyHasID(s) {
				dst[k] = mergeByID(d, s)
				continue
			}
		}
		dst[k] = deepCopy(sv)
	}
}

func deepCopy(v any) any {
	switch x := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = deepCopy(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = deepCopy(val)
		}
		return out
	default:
		return v
	}
}

// idKey returns the text of a scalar "id" (string or number), so "0" and 0 are the same key.
func idKey(v any) (string, bool) {
	m, ok := v.(map[string]any)
	if !ok {
		return "", false
	}
	switch id := m["id"].(type) {
	case string:
		return id, true
	case float64:
		return fmt.Sprint(id), true
	}
	return "", false
}

func allHaveID(a []any) bool {
	for _, v := range a {
		if _, ok := idKey(v); !ok {
			return false
		}
	}
	return true
}

func anyHasID(a []any) bool {
	for _, v := range a {
		if _, ok := idKey(v); ok {
			return true
		}
	}
	return false
}

func mergeByID(dst, src []any) []any {
	out := make([]any, 0, len(dst))
	index := map[string]int{}
	for _, v := range dst {
		key, _ := idKey(v)
		index[key] = len(out)
		out = append(out, v)
	}
	for _, v := range src {
		key, ok := idKey(v)
		if !ok {
			continue
		}
		if i, ok := index[key]; ok {
			Merge(out[i].(map[string]any), v.(map[string]any))
		} else if len(out) < maxMerged {
			index[key] = len(out)
			out = append(out, deepCopy(v))
		}
	}
	return out
}
