package state

import (
	"encoding/json"
	"reflect"
	"testing"
)

func obj(t *testing.T, s string) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal([]byte(s), &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestMergeScalarsAndNested(t *testing.T) {
	dst := obj(t, `{"a":1,"b":{"c":1,"d":2}}`)
	Merge(dst, obj(t, `{"a":2,"b":{"c":3}}`))
	if !reflect.DeepEqual(dst, obj(t, `{"a":2,"b":{"c":3,"d":2}}`)) {
		t.Fatalf("got %v", dst)
	}
}

func TestMergeArraysByID(t *testing.T) {
	dst := obj(t, `{"ams":{"ams":[{"id":"0","humidity":"3","tray":[{"id":"0","remain":50},{"id":"1","remain":20}]}]}}`)
	Merge(dst, obj(t, `{"ams":{"ams":[{"id":"0","tray":[{"id":"1","remain":19}]}]}}`))
	want := obj(t, `{"ams":{"ams":[{"id":"0","humidity":"3","tray":[{"id":"0","remain":50},{"id":"1","remain":19}]}]}}`)
	if !reflect.DeepEqual(dst, want) {
		t.Fatalf("got %v", dst)
	}
}

func TestMergeArrayWithoutIDReplaces(t *testing.T) {
	dst := obj(t, `{"hms":[{"attr":1,"code":2}]}`)
	Merge(dst, obj(t, `{"hms":[]}`))
	if len(dst["hms"].([]any)) != 0 {
		t.Fatalf("got %v", dst)
	}
}

func TestMergeKeysIDsByTheirText(t *testing.T) {
	dst := map[string]any{"ams": map[string]any{"ams": []any{map[string]any{"id": "0", "a": float64(1)}}}}
	Merge(dst, map[string]any{"ams": map[string]any{"ams": []any{map[string]any{"id": float64(0), "b": float64(2)}}}})
	units := dst["ams"].(map[string]any)["ams"].([]any)
	if len(units) != 1 || units[0].(map[string]any)["a"] != float64(1) || units[0].(map[string]any)["b"] != float64(2) {
		t.Fatalf("got %v", units)
	}
}

func TestMergeIgnoresIDLessElementsOfAnIDArray(t *testing.T) {
	dst := obj(t, `{"u":[{"id":"0","a":1},{"id":"1","a":1}]}`)
	Merge(dst, obj(t, `{"u":[{"id":"0","a":2},{"b":3}]}`))
	want := obj(t, `{"u":[{"id":"0","a":2},{"id":"1","a":1}]}`)
	if !reflect.DeepEqual(dst, want) {
		t.Fatalf("got %v", dst)
	}
}

func TestMergeCapsArraysAt64(t *testing.T) {
	var old, add []any
	for i := 0; i < 64; i++ {
		old = append(old, map[string]any{"id": float64(i)})
	}
	add = append(add, map[string]any{"id": float64(100)}, map[string]any{"id": float64(0), "x": true})
	dst := map[string]any{"u": old}
	Merge(dst, map[string]any{"u": add})
	got := dst["u"].([]any)
	if len(got) != 64 {
		t.Fatalf("len %d", len(got))
	}
	if got[0].(map[string]any)["x"] != true {
		t.Fatalf("existing element not merged: %v", got[0])
	}
}

func TestMergeDoesNotAliasSrc(t *testing.T) {
	src := obj(t, `{"a":{"b":[1,2]},"u":[{"id":"0","t":{"k":1}}]}`)
	dst := obj(t, `{"u":[{"id":"1"}]}`)
	Merge(dst, src)
	src["a"].(map[string]any)["b"].([]any)[0] = float64(99)
	src["u"].([]any)[0].(map[string]any)["t"].(map[string]any)["k"] = float64(99)
	want := obj(t, `{"a":{"b":[1,2]},"u":[{"id":"1"},{"id":"0","t":{"k":1}}]}`)
	if !reflect.DeepEqual(dst, want) {
		t.Fatalf("aliased: %v", dst)
	}
}
