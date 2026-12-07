package text

import (
	"context"
	"fmt"
	"io"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	ycrdt "github.com/skyterra/y-crdt"

	"tinycld.org/packages/text/translate"
)

// driveItemsCollection is the PocketBase collection where text
// document blobs live. The roomID handed to a text RealtimeRoom IS
// the drive_items.id — text shares drive's collection (text documents
// ARE drive_items with mime=docx).
const driveItemsCollection = "drive_items"

// MaxDocxBytes caps the size of a drive_items file the bootstrap loads
// into memory at 25 MiB. A pathological or hostile blob bigger than
// this is rejected with an error rather than being slurped via
// io.ReadAll; the bootstrap-failure path in Runtime.NewDoc then
// degrades to an empty Y.Doc with a Warn log.
const MaxDocxBytes = 25 * 1024 * 1024

// makeDocxBootstrap returns the runtime bootstrap closure. On first
// open of a text room, it loads the drive_items docx referenced by
// roomID (an RTF item is bridged to docx first), parses it via
// translate.DocxToPMJSONWithSuggestions, and seeds the result into the
// freshly-minted server-side Y.Doc, plus the recovered suggestion
// entries into its `suggestions` Y.Map.
//
// The hook is invoked synchronously inside Runtime.NewDoc, before the
// broker delivers any SyncReply. So peers always see populated state
// regardless of join order.
//
// A drive_item with no attached file (newly-created, mid-upload) reads
// as zero bytes; the closure returns nil and the room continues with
// an empty Y.Doc. Subsequent edits flow normally; the flush will
// write a docx out from scratch on the first save.
//
// Parser warnings (tracked changes stripped, unsupported nodes coerced,
// etc.) are stashed on the runtime keyed by roomID for the OnConnect
// ServerHelloFn to surface to the joining client via MsgServerHello.
func makeDocxBootstrap(app core.App, runtime *Runtime) func(ctx context.Context, roomID string, doc *ycrdt.Doc) error {
	return func(ctx context.Context, roomID string, doc *ycrdt.Doc) error {
		item, err := app.FindRecordById(driveItemsCollection, roomID)
		if err != nil {
			return fmt.Errorf("text: load drive_items %s: %w", roomID, err)
		}
		// Authorize already refuses such an item; this keeps a room that
		// slips past it from seeding another format's bytes as docx.
		if mt := item.GetString("mime_type"); !isEditableMime(mt) {
			return fmt.Errorf("text: bootstrap %s (%q): %w", roomID, mt, errNotEditable)
		}
		rawBytes, err := readDriveItemBytes(app, item)
		if err != nil {
			return fmt.Errorf("text: read source for %s: %w", roomID, err)
		}
		if len(rawBytes) == 0 {
			// Empty file; first edit populates the Y.Doc and the
			// flush serializes a fresh docx.
			return nil
		}

		// RTF items are bridged to docx so the docx->PM walk below is
		// format-agnostic (docx passes through untouched).
		docxBytes, err := sourceBytesToDocx(ctx, item.GetString("mime_type"), rawBytes)
		if err != nil {
			return fmt.Errorf("text: normalize source for %s: %w", roomID, err)
		}

		pmJSON, warnings, entries, err := translate.DocxToPMJSONWithSuggestions(ctx, docxBytes)
		if err != nil {
			return fmt.Errorf("text: parse docx for %s: %w", roomID, err)
		}

		if err := translate.SeedFromPMJSON(doc, pmJSON); err != nil {
			return fmt.Errorf("text: seed Y.Doc for %s: %w", roomID, err)
		}

		// Populate the Yjs `suggestions` Y.Map with the entries recovered
		// from customXml/tinycld-suggestions.xml so the review drawer
		// surfaces the existing revisions on first open. The client-side
		// SuggestionsMap is first-writer-wins on create, so this seed is
		// idempotent across re-bootstraps.
		seedSuggestionsMap(doc, entries)

		runtime.SetImportWarnings(roomID, warnings)
		return nil
	}
}

// seedSuggestionsMap writes the entries into the document's `suggestions`
// Y.Map. Mirrors the (id, authorId, createdAt, status, optional
// resolvedBy/resolvedAt/note) shape that readSuggestionsMap consumes on
// the flush side; together they round-trip the lifecycle metadata
// through docx ↔ Y.Doc.
//
// No-op when entries is empty (the customXml part was absent or carried
// no entry rows — e.g. a Word-authored docx whose <w:ins>/<w:del> marks
// were lifted into PM via the synthesized-id path but had no tinycld
// lifecycle data attached).
func seedSuggestionsMap(doc *ycrdt.Doc, entries []translate.SuggestionMapEntry) {
	if len(entries) == 0 {
		return
	}
	m, ok := doc.GetMap("suggestions").(*ycrdt.YMap)
	if !ok {
		return
	}
	for _, e := range entries {
		obj := map[string]interface{}{
			"id":        e.ID,
			"authorId":  e.AuthorID,
			"createdAt": e.CreatedAt,
			"status":    e.Status,
		}
		if e.ResolvedBy != "" {
			obj["resolvedBy"] = e.ResolvedBy
			obj["resolvedAt"] = e.ResolvedAt
		}
		if e.Note != "" {
			obj["note"] = e.Note
		}
		m.Set(e.ID, obj)
	}
}

// readDriveItemBytes loads the file attachment from a drive_items
// record. Mirrors calc/server/persist.go::readDriveItemBytes; the only
// divergence is the MaxDocxBytes cap enforced via readCappedBytes.
func readDriveItemBytes(app core.App, item *core.Record) ([]byte, error) {
	filename := item.GetString("file")
	if filename == "" {
		return nil, nil
	}

	fsys, err := app.NewFilesystem()
	if err != nil {
		return nil, fmt.Errorf("open filesystem: %w", err)
	}
	defer fsys.Close()

	key := item.BaseFilesPath() + "/" + filename
	rdr, err := fsys.GetReader(key)
	if err != nil {
		return nil, fmt.Errorf("get reader for %s: %w", key, err)
	}
	defer rdr.Close()

	return readCappedBytes(rdr, MaxDocxBytes)
}

// readCappedBytes reads from r up to limit+1 bytes; if the read
// returns more than `limit` bytes the source is over-sized and we
// surface an error instead of returning truncated content. Separated
// out so bootstrap_test.go can exercise the cap with a synthetic
// reader.
func readCappedBytes(r io.Reader, limit int64) ([]byte, error) {
	buf, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(buf)) > limit {
		return nil, fmt.Errorf("docx exceeds size cap of %d bytes", limit)
	}
	return buf, nil
}
