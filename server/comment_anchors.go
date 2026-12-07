package text

import (
	"encoding/base64"
	"fmt"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	ycrdt "github.com/skyterra/y-crdt"

	"tinycld.org/core/logging"
	"tinycld.org/packages/text/translate"
)

// A comment's anchor is two Yjs relative positions stored on the root
// text_comments row (anchor_start, anchor_end). The editor resolves them
// against the document and draws the range; nothing is written to the
// document, so a commentor, who may never write to it, can comment.
//
// Comments made before this anchored themselves with a `tinycldComment` mark
// in the document. When a client connects to a room, Runtime.convertLegacyComments
// moves each such anchor onto its row and removes the mark. The editor reads
// the marks too, so a comment whose conversion failed keeps its anchor.

const (
	commentsCollection = "text_comments"
	legacyCommentMark  = "tinycldComment"
)

var commentAnchorLog = logging.ForPackage("text")

type commentAnchor struct {
	start string
	end   string
}

// encodeRelativePosition encodes a Yjs relative position the way the client
// stores it: Y.encodeRelativePosition bytes, standard base64.
func encodeRelativePosition(pos *ycrdt.RelativePosition) string {
	return base64.StdEncoding.EncodeToString(ycrdt.EncodeRelativePosition(pos))
}

// legacyCommentAnchors returns, for each comment id that has marks in the
// document, the anchor covering its first to its last marked character, and
// the mark spans to remove. Spans whose mark carries no comment id are
// returned under the empty id: they anchor nothing and only need removing.
//
// Both positions associate with the character before them (assoc -1), as
// y-tiptap's absolutePositionToRelativePosition does for the anchors the
// client makes, so a converted anchor behaves like a new one.
func legacyCommentAnchors(doc *ycrdt.Doc) (map[string]commentAnchor, map[string][]translate.MarkSpan, error) {
	spans, err := translate.FindMarkSpans(doc, legacyCommentMark)
	if err != nil {
		return nil, nil, err
	}
	byID := map[string][]translate.MarkSpan{}
	var order []string
	for _, s := range spans {
		id, _ := s.Attrs["commentId"].(string)
		if _, seen := byID[id]; !seen {
			order = append(order, id)
		}
		byID[id] = append(byID[id], s)
	}
	anchors := make(map[string]commentAnchor, len(order))
	for _, id := range order {
		if id == "" {
			continue
		}
		idSpans := byID[id]
		first, last := idSpans[0], idSpans[len(idSpans)-1]
		anchors[id] = commentAnchor{
			start: encodeRelativePosition(ycrdt.NewRelativePositionFromTypeIndex(first.Text, first.Index, -1)),
			end:   encodeRelativePosition(ycrdt.NewRelativePositionFromTypeIndex(last.Text, last.Index+last.Length, -1)),
		}
	}
	return anchors, byID, nil
}

// convertLegacyCommentMarks stores the anchor of every marked comment in the
// document on its root text_comments row, then removes the marks of the
// comments whose rows were stored. It returns the Yjs update that removed the
// marks (nil when none were) and whether every mark is gone. A row that
// already has an anchor is left as it is (an earlier conversion stored it and
// the room closed before its document was saved), and its mark is removed. A
// comment whose row could not be written keeps its mark.
//
// The caller holds the document for the whole call. A live room converts in
// steps instead (Runtime.convertLegacyComments), so the database writes run
// without holding the document.
func convertLegacyCommentMarks(app core.App, roomID string, doc *ycrdt.Doc) ([]byte, bool, error) {
	anchors, _, err := legacyCommentAnchors(doc)
	if err != nil {
		return nil, false, err
	}
	stored := storeLegacyCommentAnchors(app, roomID, anchors)
	return removeConvertedCommentMarks(doc, stored)
}

// storeLegacyCommentAnchors writes each anchor to its comment's root row and
// returns the comment ids whose marks may now be removed.
func storeLegacyCommentAnchors(app core.App, roomID string, anchors map[string]commentAnchor) map[string]bool {
	stored := make(map[string]bool, len(anchors))
	for id, anchor := range anchors {
		if err := storeCommentAnchor(app, roomID, id, anchor); err != nil {
			commentAnchorLog.Warn("keeping a legacy comment mark: its anchor could not be stored",
				"roomID", roomID, "commentID", id, "err", err)
			continue
		}
		stored[id] = true
	}
	return stored
}

// removeConvertedCommentMarks removes the marks of the stored comments, and
// marks with no comment id, which anchor nothing. It finds the marks again
// rather than reusing earlier spans: the document may have changed since the
// anchors were read. It returns the update that removed them and whether no
// legacy mark is left.
func removeConvertedCommentMarks(doc *ycrdt.Doc, stored map[string]bool) ([]byte, bool, error) {
	_, byID, err := legacyCommentAnchors(doc)
	if err != nil {
		return nil, false, err
	}
	var remove []translate.MarkSpan
	done := true
	for id, spans := range byID {
		if id != "" && !stored[id] {
			done = false
			continue
		}
		remove = append(remove, spans...)
	}
	if len(remove) == 0 {
		return nil, done, nil
	}
	before := ycrdt.EncodeStateVector(doc, nil, ycrdt.NewUpdateEncoderV1())
	translate.RemoveMarkSpans(doc, remove)
	return ycrdt.EncodeStateAsUpdate(doc, before), done, nil
}

func storeCommentAnchor(app core.App, itemID, commentID string, anchor commentAnchor) error {
	rows, err := app.FindRecordsByFilter(
		commentsCollection,
		"drive_item = {:item} && comment_id = {:comment} && parent_comment = ''",
		"", 0, 0,
		map[string]any{"item": itemID, "comment": commentID},
	)
	if err != nil {
		return fmt.Errorf("find comment rows: %w", err)
	}
	for _, row := range rows {
		if row.GetString("anchor_start") != "" {
			continue
		}
		row.Set("anchor_start", anchor.start)
		row.Set("anchor_end", anchor.end)
		if err := app.Save(row); err != nil {
			return fmt.Errorf("save comment row %s: %w", row.Id, err)
		}
	}
	return nil
}

// convertLegacyComments converts the legacy comment marks of a live room. It
// runs from OnConnect, which the broker calls for each connection after the
// join (outside the broker lock) and before it reads the client's sync
// request, so the connecting client syncs the converted document. Clients
// already in the room get the mark removal as an update.
//
// It works in three steps so the database writes hold neither the broker nor
// the document: read the anchors under the document lock, write them to the
// rows with no lock, then remove the converted marks under the lock. A room
// whose marks are all gone is not walked again.
func (r *Runtime) convertLegacyComments(app core.App, roomID string) {
	th := r.handleFor(roomID)
	if th == nil {
		return
	}
	th.mu.Lock()
	if th.closed || th.doc == nil || th.legacyCommentsDone {
		th.mu.Unlock()
		return
	}
	anchors, byID, err := legacyCommentAnchors(th.doc)
	if err == nil && len(byID) == 0 {
		th.legacyCommentsDone = true
	}
	th.mu.Unlock()
	if err != nil {
		commentAnchorLog.Warn("legacy comment mark conversion failed", "roomID", roomID, "err", err)
		return
	}
	if len(byID) == 0 {
		return
	}

	stored := storeLegacyCommentAnchors(app, roomID, anchors)

	th.mu.Lock()
	if th.closed || th.doc == nil {
		th.mu.Unlock()
		return
	}
	update, done, err := removeConvertedCommentMarks(th.doc, stored)
	if done {
		th.legacyCommentsDone = true
	}
	th.mu.Unlock()
	if err != nil {
		commentAnchorLog.Warn("legacy comment mark removal failed", "roomID", roomID, "err", err)
		return
	}
	if len(update) == 0 {
		return
	}
	if room := r.RoomFor(roomID); room != nil {
		if err := room.PublishDocUpdate(update); err != nil {
			commentAnchorLog.Warn("legacy comment mark removal broadcast failed", "roomID", roomID, "err", err)
		}
	}
}
