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
