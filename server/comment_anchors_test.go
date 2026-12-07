package text

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	ycrdt "github.com/skyterra/y-crdt"

	"tinycld.org/core/realtime"
	"tinycld.org/core/sharelink"
	"tinycld.org/packages/text/translate"
)

// A document as the previous editor saved it: three comments anchored by
// tinycldComment marks. y-tiptap stores an overlapping mark type under a
// hashed key, so c2 uses one; c3 has no text_comments row.
//
//	p1: "Hello " + [c1 "world"] + "!"
//	p2: "abc" + [c2 "def"]
//	p3: [c2 "ghi"] + "jkl" + [c3 "mno"]
const legacyMarkedDoc = `{"type":"doc","content":[
 {"type":"paragraph","content":[
  {"type":"text","text":"Hello "},
  {"type":"text","text":"world","marks":[{"type":"tinycldComment","attrs":{"commentId":"c1"}}]},
  {"type":"text","text":"!"}]},
 {"type":"paragraph","content":[
  {"type":"text","text":"abc"},
  {"type":"text","text":"def","marks":[{"type":"tinycldComment--AbCd1234","attrs":{"commentId":"c2"}}]}]},
 {"type":"paragraph","content":[
  {"type":"text","text":"ghi","marks":[{"type":"tinycldComment--AbCd1234","attrs":{"commentId":"c2"}}]},
  {"type":"text","text":"jkl"},
  {"type":"text","text":"mno","marks":[{"type":"tinycldComment","attrs":{"commentId":"c3"}}]}]}
]}`

func seedLegacyMarkedDoc(t *testing.T) *ycrdt.Doc {
	t.Helper()
	doc := ycrdt.NewDoc("legacy", false, nil, nil, false)
	installYXmlElementPatcher(doc)
	if err := translate.SeedFromPMJSON(doc, []byte(legacyMarkedDoc)); err != nil {
		t.Fatalf("SeedFromPMJSON: %v", err)
	}
	return doc
}

// paragraphText returns the YXmlText of the n-th top-level paragraph.
func paragraphText(t *testing.T, doc *ycrdt.Doc, n int) *ycrdt.YXmlText {
	t.Helper()
	frag := doc.GetXmlFragment("prosemirror").(*ycrdt.YXmlFragment)
	para := frag.ToArray()[n].(*ycrdt.YXmlElement)
	return para.ToArray()[0].(*ycrdt.YXmlText)
}

func resolveAnchor(t *testing.T, doc *ycrdt.Doc, encoded string) (ycrdt.IAbstractType, int) {
	t.Helper()
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatalf("decode anchor %q: %v", encoded, err)
	}
	abs := ycrdt.CreateAbsolutePositionFromRelativePosition(decodeRelativePosition(t, raw), doc)
	if abs == nil {
		t.Fatalf("anchor %q does not resolve", encoded)
	}
	return abs.Type, abs.Index
}

// sameText reports whether a resolved position's type is the given text.
// y-crdt files a YXmlText's items under its embedded YText.
func sameText(resolved ycrdt.IAbstractType, text *ycrdt.YXmlText) bool {
	inner, ok := resolved.(*ycrdt.YText)
	return ok && inner == &text.YText
}

func TestLegacyCommentAnchors_CoverTheMarkedRange(t *testing.T) {
	doc := seedLegacyMarkedDoc(t)
	anchors, _, err := legacyCommentAnchors(doc)
	if err != nil {
		t.Fatalf("legacyCommentAnchors: %v", err)
	}
	p1, p2, p3 := paragraphText(t, doc, 0), paragraphText(t, doc, 1), paragraphText(t, doc, 2)

	cases := []struct {
		id         string
		startText  *ycrdt.YXmlText
		startIndex int
		endText    *ycrdt.YXmlText
		endIndex   int
	}{
		{"c1", p1, 6, p1, 11},
		// A mark split across paragraphs anchors from its first to its last
		// marked character.
		{"c2", p2, 3, p3, 3},
		{"c3", p3, 6, p3, 9},
	}
	for _, c := range cases {
		a, ok := anchors[c.id]
		if !ok {
			t.Fatalf("no anchor for %s", c.id)
		}
		if text, index := resolveAnchor(t, doc, a.start); !sameText(text, c.startText) || index != c.startIndex {
			t.Errorf("%s start = %d, want %d in its paragraph", c.id, index, c.startIndex)
		}
		if text, index := resolveAnchor(t, doc, a.end); !sameText(text, c.endText) || index != c.endIndex {
			t.Errorf("%s end = %d, want %d in its paragraph", c.id, index, c.endIndex)
		}
	}
}

// An anchor follows its text when someone types before it, which is what a
// mark did and what a stored position must keep doing.
func TestLegacyCommentAnchors_FollowEditsBeforeThem(t *testing.T) {
	doc := seedLegacyMarkedDoc(t)
	anchors, _, err := legacyCommentAnchors(doc)
	if err != nil {
		t.Fatalf("legacyCommentAnchors: %v", err)
	}
	p1 := paragraphText(t, doc, 0)
	p1.Insert(0, "Oh, ", nil)

	if _, index := resolveAnchor(t, doc, anchors["c1"].start); index != 10 {
		t.Errorf("c1 start after insert = %d, want 10", index)
	}
	if _, index := resolveAnchor(t, doc, anchors["c1"].end); index != 15 {
		t.Errorf("c1 end after insert = %d, want 15", index)
	}
}

func TestLegacyCommentAnchors_ShiftByUTF16Units(t *testing.T) {
	doc := ycrdt.NewDoc("utf16", false, nil, nil, false)
	installYXmlElementPatcher(doc)
	pm := `{"type":"doc","content":[{"type":"paragraph","content":[
	 {"type":"text","text":"😀 "},
	 {"type":"text","text":"x","marks":[{"type":"tinycldComment","attrs":{"commentId":"c1"}}]}]}]}`
	if err := translate.SeedFromPMJSON(doc, []byte(pm)); err != nil {
		t.Fatalf("SeedFromPMJSON: %v", err)
	}
	anchors, _, err := legacyCommentAnchors(doc)
	if err != nil {
		t.Fatalf("legacyCommentAnchors: %v", err)
	}
	// The emoji is two UTF-16 units, the unit the client's positions use.
	if _, index := resolveAnchor(t, doc, anchors["c1"].start); index != 3 {
		t.Errorf("start = %d, want 3", index)
	}
	if _, index := resolveAnchor(t, doc, anchors["c1"].end); index != 4 {
		t.Errorf("end = %d, want 4", index)
	}
}

// seedCommentRow writes a text_comments row through the app (a server-side
// fixture; the conversion under test is server-side too).
func seedCommentRow(t *testing.T, app core.App, itemID, authorID, commentID, parentID, anchorStart string) *core.Record {
	t.Helper()
	col, err := app.FindCollectionByNameOrId(commentsCollection)
	if err != nil {
		t.Fatalf("find text_comments: %v", err)
	}
	row := core.NewRecord(col)
	row.Set("drive_item", itemID)
	row.Set("comment_id", commentID)
	row.Set("body", "body of "+commentID)
	row.Set("author", authorID)
	row.Set("author_name", "Sharee")
	row.Set("parent_comment", parentID)
	row.Set("anchor_start", anchorStart)
	if anchorStart != "" {
		row.Set("anchor_end", anchorStart)
	}
	if err := app.Save(row); err != nil {
		t.Fatalf("save comment row: %v", err)
	}
	return row
}

func TestConvertLegacyCommentMarks_StoresAnchorsAndRemovesMarks(t *testing.T) {
	env := setupTextCommentsRLSApp(t)
	app := env.app
	itemID := env.item.Id
	c1 := seedCommentRow(t, app, itemID, env.sharee.Id, "c1", "", "")
	c1Reply := seedCommentRow(t, app, itemID, env.sharee.Id, "c1", c1.Id, "")
	c2 := seedCommentRow(t, app, itemID, env.sharee.Id, "c2", "", "c3RvcmVk")

	doc := seedLegacyMarkedDoc(t)
	textBefore, err := translate.PMJSONFromYDoc(doc)
	if err != nil {
		t.Fatalf("PMJSONFromYDoc: %v", err)
	}
	want, _, err := legacyCommentAnchors(doc)
	if err != nil {
		t.Fatalf("legacyCommentAnchors: %v", err)
	}

	if _, _, err := convertLegacyCommentMarks(app, itemID, doc); err != nil {
		t.Fatalf("convertLegacyCommentMarks: %v", err)
	}

	got := reloadRecord(t, app, c1)
	if got.GetString("anchor_start") != want["c1"].start || got.GetString("anchor_end") != want["c1"].end {
		t.Errorf("c1 anchor = (%q, %q), want (%q, %q)",
			got.GetString("anchor_start"), got.GetString("anchor_end"), want["c1"].start, want["c1"].end)
	}
	if reloadRecord(t, app, c1Reply).GetString("anchor_start") != "" {
		t.Error("a reply got an anchor; only the root row of a thread carries it")
	}
	if reloadRecord(t, app, c2).GetString("anchor_start") != "c3RvcmVk" {
		t.Error("an anchor an earlier conversion stored was overwritten")
	}

	spans, err := translate.FindMarkSpans(doc, legacyCommentMark)
	if err != nil {
		t.Fatalf("FindMarkSpans: %v", err)
	}
	if len(spans) != 0 {
		t.Errorf("%d legacy comment marks left in the document", len(spans))
	}
	if after := mustPMText(t, doc); after != pmText(t, textBefore) {
		t.Errorf("document text changed: %q -> %q", pmText(t, textBefore), after)
	}
}

// When a row cannot be written the mark stays: the editor still reads it, so
// the comment keeps its anchor until a later conversion succeeds.
func TestConvertLegacyCommentMarks_KeepsMarksItCouldNotStore(t *testing.T) {
	app := setupTestApp(t) // no text_comments collection: every store fails
	doc := seedLegacyMarkedDoc(t)

	if _, done, err := convertLegacyCommentMarks(app, "item", doc); err != nil || done {
		t.Fatalf("convertLegacyCommentMarks: done=%v err=%v; want marks kept", done, err)
	}
	spans, err := translate.FindMarkSpans(doc, legacyCommentMark)
	if err != nil {
		t.Fatalf("FindMarkSpans: %v", err)
	}
	if len(spans) != 4 {
		t.Errorf("%d marks left, want all 4 kept", len(spans))
	}
}

// A connection to a room converts the room document's marks before the
// server answers the client's sync (OnConnect runs first), outside the
// broker lock, and a later connection does not walk the document again.
func TestOnConnect_ConvertsLegacyCommentMarks(t *testing.T) {
	env := setupTextCommentsRLSApp(t)
	app := env.app
	row := seedCommentRow(t, app, env.item.Id, env.sharee.Id, "c1", "", "")

	runtime := NewRuntime()
	handle, err := runtime.NewDoc(env.item.Id)
	if err != nil {
		t.Fatalf("NewDoc: %v", err)
	}
	defer func() { _ = handle.Close() }()
	th := handle.(*textDocHandle)
	if err := translate.SeedFromPMJSON(th.doc, []byte(legacyMarkedDoc)); err != nil {
		t.Fatalf("SeedFromPMJSON: %v", err)
	}

	hello := makeOnConnect(app, runtime)
	if _, err := hello(env.item.Id, realtime.NewClientForTest(env.sharee.Id)); err != nil {
		t.Fatalf("hello: %v", err)
	}

	if reloadRecord(t, app, row).GetString("anchor_start") == "" {
		t.Error("the room's comment row got no anchor")
	}
	spans, err := translate.FindMarkSpans(th.doc, legacyCommentMark)
	if err != nil {
		t.Fatalf("FindMarkSpans: %v", err)
	}
	if len(spans) != 0 {
		t.Errorf("%d legacy comment marks left in the room document", len(spans))
	}
	if !th.legacyCommentsDone {
		t.Error("a room with no legacy marks left is not recorded as converted")
	}
}

// The update the conversion returns is what peers already in the room
// receive; applied to their copy of the document it removes the marks too.
func TestConvertLegacyCommentMarks_UpdateRemovesMarksForPeers(t *testing.T) {
	env := setupTextCommentsRLSApp(t)
	app := env.app
	seedCommentRow(t, app, env.item.Id, env.sharee.Id, "c1", "", "")

	doc := seedLegacyMarkedDoc(t)
	peer := ycrdt.NewDoc("peer", false, nil, nil, false)
	installYXmlElementPatcher(peer)
	ycrdt.ApplyUpdate(peer, ycrdt.EncodeStateAsUpdate(doc, nil), nil)

	update, done, err := convertLegacyCommentMarks(app, env.item.Id, doc)
	if err != nil || !done {
		t.Fatalf("convertLegacyCommentMarks: done=%v err=%v", done, err)
	}
	if len(update) == 0 {
		t.Fatal("no update for the peers")
	}
	ycrdt.ApplyUpdate(peer, update, nil)

	spans, err := translate.FindMarkSpans(peer, legacyCommentMark)
	if err != nil {
		t.Fatalf("FindMarkSpans: %v", err)
	}
	if len(spans) != 0 {
		t.Errorf("%d legacy comment marks left in the peer's document", len(spans))
	}
}

func reloadRecord(t *testing.T, app core.App, rec *core.Record) *core.Record {
	t.Helper()
	got, err := app.FindRecordById(rec.Collection().Name, rec.Id)
	if err != nil {
		t.Fatalf("reload %s: %v", rec.Id, err)
	}
	return got
}

func mustPMText(t *testing.T, doc *ycrdt.Doc) string {
	t.Helper()
	pm, err := translate.PMJSONFromYDoc(doc)
	if err != nil {
		t.Fatalf("PMJSONFromYDoc: %v", err)
	}
	return pmText(t, pm)
}

// pmText flattens a ProseMirror JSON document to its text, one line per
// paragraph, ignoring marks.
func pmText(t *testing.T, pm []byte) string {
	t.Helper()
	var root translate.PMNode
	if err := json.Unmarshal(pm, &root); err != nil {
		t.Fatalf("unmarshal PM JSON: %v", err)
	}
	var lines []string
	for _, block := range root.Content {
		var b strings.Builder
		for _, inline := range block.Content {
			b.WriteString(inline.Text)
		}
		lines = append(lines, b.String())
	}
	return strings.Join(lines, "\n")
}

// The server hello tells a client whether it may read and add comments.
// A commentor may, and stays read-only on the document; an anonymous
// commentor-link visitor may not until they sign in.
func TestOnConnect_CanComment(t *testing.T) {
	app := setupAuthTestApp(t)
	item := seedSharedItem(t, app, nil, "doc.docx")
	roles := []string{"owner", "editor", "commentor", "viewer"}
	users := map[string]*core.Record{}
	for _, role := range roles {
		users[role] = mustCreateUser(t, app, role+"@example.com")
		seedShare(t, app, item.Id, users[role].Id, role)
	}
	stranger := mustCreateUser(t, app, "stranger@example.com")

	cases := []struct {
		name           string
		conn           *realtime.Client
		wantCanComment bool
		wantReadOnly   bool
	}{
		{"owner", realtime.NewClientForTest(users["owner"].Id), true, false},
		{"editor", realtime.NewClientForTest(users["editor"].Id), true, false},
		{"commentor", realtime.NewClientForTest(users["commentor"].Id), true, true},
		{"viewer", realtime.NewClientForTest(users["viewer"].Id), false, true},
		{"stranger", realtime.NewClientForTest(stranger.Id), false, true},
		{"anon commentor link", realtime.NewAnonClientForTest(sharelink.RoleCommentor, "Anon Owl"), false, true},
	}
	hello := makeOnConnect(app, NewRuntime())
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			raw, err := hello(item.Id, c.conn)
			if err != nil {
				t.Fatalf("hello: %v", err)
			}
			var got serverHelloPayload
			if err := json.Unmarshal(raw, &got); err != nil {
				t.Fatalf("unmarshal hello: %v", err)
			}
			var wire map[string]any
			if err := json.Unmarshal(raw, &wire); err != nil {
				t.Fatalf("unmarshal hello: %v", err)
			}
			if wire["canComment"] != c.wantCanComment {
				t.Errorf("canComment = %v, want %v", wire["canComment"], c.wantCanComment)
			}
			if got.ReadOnly != c.wantReadOnly {
				t.Errorf("readOnly = %v, want %v", got.ReadOnly, c.wantReadOnly)
			}
		})
	}
}

// decodeRelativePosition reads the bytes Y.encodeRelativePosition writes
// (lib0 encoding: a varuint tag, the item id / root name / type id, then a
// varint assoc). y-crdt's own DecodeRelativePosition misreads them, so the
// test decodes the client's wire format itself; that also pins the bytes
// to the format the client reads.
func decodeRelativePosition(t *testing.T, raw []byte) *ycrdt.RelativePosition {
	t.Helper()
	pos := 0
	readUint := func() int {
		n, shift := 0, 0
		for {
			if pos >= len(raw) {
				t.Fatalf("relative position %v ends early", raw)
			}
			b := raw[pos]
			pos++
			n |= int(b&0x7f) << shift
			if b < 0x80 {
				return n
			}
			shift += 7
		}
	}
	readInt := func() int {
		b := raw[pos]
		pos++
		n := int(b & 0x3f)
		negative := b&0x40 != 0
		shift := 6
		for b&0x80 != 0 {
			b = raw[pos]
			pos++
			n |= int(b&0x7f) << shift
			shift += 7
		}
		if negative {
			return -n
		}
		return n
	}
	rpos := &ycrdt.RelativePosition{}
	switch readUint() {
	case 0:
		client := readUint()
		clock := readUint()
		id := ycrdt.GenID(client, clock)
		rpos.Item = &id
	case 1:
		length := readUint()
		rpos.Tname = string(raw[pos : pos+length])
		pos += length
	case 2:
		client := readUint()
		clock := readUint()
		id := ycrdt.GenID(client, clock)
		rpos.Type = &id
	default:
		t.Fatalf("relative position %v has an unknown tag", raw)
	}
	if pos < len(raw) {
		rpos.Assoc = readInt()
	}
	return rpos
}

// A mark can reach a room after a connection already found none: a client
// writes it in an update (an editor from before stored anchors). The next
// connection must convert it, whether the room stayed open or was parked
// and reopened.
func TestOnConnect_ConvertsAMarkWrittenAfterAnEarlierConnection(t *testing.T) {
	env := setupTextCommentsRLSApp(t)
	app := env.app
	row := seedCommentRow(t, app, env.item.Id, env.sharee.Id, "c1", "", "")

	runtime := NewRuntime()
	handle, err := runtime.NewDoc(env.item.Id)
	if err != nil {
		t.Fatalf("NewDoc: %v", err)
	}
	defer func() { _ = handle.Close() }()
	th := handle.(*textDocHandle)
	plain := `{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Hello world!"}]}]}`
	if err := translate.SeedFromPMJSON(th.doc, []byte(plain)); err != nil {
		t.Fatalf("SeedFromPMJSON: %v", err)
	}

	hello := makeOnConnect(app, runtime)
	if _, err := hello(env.item.Id, realtime.NewClientForTest(env.sharee.Id)); err != nil {
		t.Fatalf("first hello: %v", err)
	}

	// A client marks "world" the old way and sends the update.
	state, err := handle.EncodeStateAsUpdate()
	if err != nil {
		t.Fatalf("EncodeStateAsUpdate: %v", err)
	}
	client := ycrdt.NewDoc("old-client", false, nil, nil, false)
	installYXmlElementPatcher(client)
	ycrdt.ApplyUpdate(client, state, nil)
	before := ycrdt.EncodeStateVector(client, nil, ycrdt.NewUpdateEncoderV1())
	paragraphText(t, client, 0).Format(6, 5, ycrdt.Object{legacyCommentMark: map[string]any{"commentId": "c1"}})
	if err := handle.ApplyUpdate(ycrdt.EncodeStateAsUpdate(client, before)); err != nil {
		t.Fatalf("ApplyUpdate: %v", err)
	}

	if _, err := hello(env.item.Id, realtime.NewClientForTest(env.sharee.Id)); err != nil {
		t.Fatalf("second hello: %v", err)
	}

	if reloadRecord(t, app, row).GetString("anchor_start") == "" {
		t.Error("the mark the client wrote after the first connection was not converted")
	}
	spans, err := translate.FindMarkSpans(th.doc, legacyCommentMark)
	if err != nil {
		t.Fatalf("FindMarkSpans: %v", err)
	}
	if len(spans) != 0 {
		t.Errorf("%d legacy comment marks left in the room document", len(spans))
	}
}
