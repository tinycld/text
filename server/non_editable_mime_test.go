package text

import (
	"bytes"
	"context"
	"errors"
	"testing"

	"tinycld.org/core/realtime"
	"tinycld.org/core/sharelink"
)

// The editor can open only docx and RTF. A drive item of any other type
// (a .md or .txt upload, an item with no mime) must never get a room, and a
// flush must never write docx bytes into it: that replaced the original
// text of a .md/.txt file with a docx blob.

const markdownSource = "# Notes\n\nThe original markdown text.\n"

func TestDocxBytesToSource_RefusesNonEditableMime(t *testing.T) {
	for _, mt := range []string{"text/markdown", "text/plain", "application/pdf", ""} {
		if _, _, err := docxBytesToSource(t.Context(), mt, []byte("PK\x03\x04")); !errors.Is(err, errNotEditable) {
			t.Errorf("docxBytesToSource(%q): want errNotEditable, got %v", mt, err)
		}
	}
}

func TestSourceBytesToDocx_RefusesNonEditableMime(t *testing.T) {
	for _, mt := range []string{"text/markdown", "text/plain", ""} {
		if _, err := sourceBytesToDocx(t.Context(), mt, []byte(markdownSource)); !errors.Is(err, errNotEditable) {
			t.Errorf("sourceBytesToDocx(%q): want errNotEditable, got %v", mt, err)
		}
	}
}

func TestBootstrap_RefusesNonEditableItem(t *testing.T) {
	app := setupTestApp(t)
	item := seedDriveItem(t, app, "notes.md", []byte(markdownSource))
	item.Set("mime_type", "text/markdown")
	if err := app.Save(item); err != nil {
		t.Fatalf("set mime: %v", err)
	}

	runtime := NewRuntime()
	runtime.SetBootstrap(makeDocxBootstrap(app, runtime))
	handle, err := runtime.NewDoc(item.Id)
	if err != nil {
		t.Fatalf("NewDoc: %v", err)
	}
	defer func() { _ = handle.Close() }()

	if err := runtime.Seed(context.Background(), item.Id, handle); !errors.Is(err, errNotEditable) {
		t.Fatalf("Seed: want errNotEditable, got %v", err)
	}
}

func TestFlush_NeverWritesIntoNonEditableItem(t *testing.T) {
	app := setupTestApp(t)
	item := seedDriveItem(t, app, "notes.md", []byte(markdownSource))
	item.Set("mime_type", "text/markdown")
	if err := app.Save(item); err != nil {
		t.Fatalf("set mime: %v", err)
	}
	storedBefore := item.GetString("file")

	runtime := NewRuntime()
	handle, err := runtime.NewDoc(item.Id)
	if err != nil {
		t.Fatalf("NewDoc: %v", err)
	}
	defer func() { _ = handle.Close() }()

	flush := makeProductionFlush(app, runtime)
	if err := flush(t.Context(), item.Id, handle); !errors.Is(err, errNotEditable) {
		t.Fatalf("flush: want errNotEditable, got %v", err)
	}

	after := reload(t, app, item)
	if after.GetString("file") != storedBefore {
		t.Fatalf("flush replaced the stored file: %q -> %q", storedBefore, after.GetString("file"))
	}
	got, err := readDriveItemBytes(app, after)
	if err != nil {
		t.Fatalf("read bytes: %v", err)
	}
	if !bytes.Equal(got, []byte(markdownSource)) {
		t.Fatalf("stored bytes changed: %q", got)
	}
}

func TestAuthorize_RefusesNonEditableItem(t *testing.T) {
	app := setupAuthTestApp(t)
	owner := mustCreateUser(t, app, "owner@example.com")
	for _, mt := range []string{"text/markdown", "text/plain", ""} {
		item := seedSharedItem(t, app, owner, "notes.md")
		item.Set("mime_type", mt)
		if err := app.Save(item); err != nil {
			t.Fatalf("set mime: %v", err)
		}
		if err := makeAuthorize(app)(owner, item.Id); !errors.Is(err, errNotEditable) {
			t.Errorf("authorize(%q): want errNotEditable, got %v", mt, err)
		}
	}
}

func TestAuthorizeAnonShare_RefusesNonEditableItem(t *testing.T) {
	app := setupShareTestApp(t)
	tok, itemID := seedShareLink(t, app, sharelink.RoleEditor, true)
	item, err := app.FindRecordById(driveItemsCollection, itemID)
	if err != nil {
		t.Fatalf("find item: %v", err)
	}
	item.Set("mime_type", "text/plain")
	if err := app.Save(item); err != nil {
		t.Fatalf("set mime: %v", err)
	}

	claims := realtime.ShareClaims{ShareToken: tok, ItemID: itemID, Role: sharelink.RoleEditor}
	if err := authorizeAnonShare(app, claims, itemID); !errors.Is(err, errNotEditable) {
		t.Fatalf("anon share: want errNotEditable, got %v", err)
	}
}
