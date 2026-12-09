package text

import (
	_ "embed"
	"encoding/json"
	"fmt"

	"ganigeorgiev.com/pocketbase/pocketbase"
	"ganigeorgiev.com/pocketbase/pocketbase/core"

	"tinycld.org/core/blankfile"
	"tinycld.org/core/driveshare"
	"tinycld.org/core/oauth"
	"tinycld.org/core/offboard"
	"tinycld.org/core/realtime"
	"tinycld.org/core/sharelink"
	"tinycld.org/packages/text/translate"
)

// docxMimeType (the drive_items.mime_type for text documents, matching the
// client's DOCX_MIME_TYPE) is already declared in render_endpoint.go.

// blankDOCX is a minimal valid empty document, attached server-side to a
// blank-document create that arrives with no file. Generated from an empty
// ProseMirror doc via translate.PMJSONToDocx (the same writer the flush uses),
// so it round-trips identically to a doc the app saves itself.
//
//go:embed blank.docx
var blankDOCX []byte

// authorizeAnonShare admits an anonymous share-link visitor to a text room —
// the shared sharelink.AuthorizeAnonRoom policy adapted to realtime's
// ShareClaims shape.
func authorizeAnonShare(app core.App, claims realtime.ShareClaims, roomID string) error {
	if err := sharelink.AuthorizeAnonRoom(app, claims.ShareToken, claims.ItemID, roomID); err != nil {
		return err
	}
	return requireEditableItem(app, roomID)
}

// makeAuthorize returns the realtime.AuthorizeFn for "text-doc" rooms.
// roomID is a drive_items.id; the user may join iff they may read the
// item — its creator, or the holder of any drive_shares row — and the
// item is a type the editor opens. Viewers are admitted read-only; the
// write gate is sharelink.ReadOnlyForConn.
func makeAuthorize(app core.App) func(*core.Record, string) error {
	return func(auth *core.Record, roomID string) error {
		if auth == nil || auth.Id == "" {
			return driveshare.ErrNoAccess
		}
		if err := driveshare.CheckRead(app, auth.Id, roomID); err != nil {
			return err
		}
		return requireEditableItem(app, roomID)
	}
}

// requireEditableItem refuses a room for an item the editor cannot open
// (a .md or .txt file, or an item with no mime). Such a room would seed
// empty, and its flush would replace the file's content with docx bytes.
// Runs after the access check, so it never tells a stranger an item's type.
func requireEditableItem(app core.App, roomID string) error {
	item, err := app.FindRecordById(driveItemsCollection, roomID)
	if err != nil {
		return driveshare.ErrNoAccess
	}
	if mt := item.GetString("mime_type"); !isEditableMime(mt) {
		return fmt.Errorf("text: room %s (%q): %w", roomID, mt, errNotEditable)
	}
	return nil
}

// roomKindText is the realtime roomKind name owned by this package.
// Each connection at /api/realtime/text-doc/<drive_item_id> is gated
// by the authorize handler registered below.
const roomKindText = "text-doc"

// Register wires the text package's server-side hooks. Core's
// generator injects a call to this function from
// `server/package_extensions.go` once the package is linked.
//
// Wiring (mirrors calc's registerRealtime, plus the OnConnect hook
// new in M1 + M2):
//
//   - Authorize: enforces drive_shares membership before the WS
//     upgrade — same predicate as calc. After the access check it also
//     refuses an item the editor cannot open (requireEditableItem).
//   - RuntimeProvider: hands out per-room server-side Y.Doc handles
//     mounted on the package's Runtime; bootstrap reads the docx and
//     seeds the doc before the broker's first SyncReply.
//   - OnRoomCreate / OnDocUpdate / OnEmpty: the SaveCoordinator
//     consumes broker events to drive debounce/ceiling/teardown
//     persistence (Y.Doc -> docx -> drive_items.file).
//   - OnConnect: first converts the room's legacy comment marks
//     (convertLegacyComments), then builds the per-client
//     MsgServerHello payload ({readOnly, canComment, importWarnings}) so
//     the joining client can render parse warnings as a banner, render
//     read-only, and show comments. The server itself drops writes from
//     read-only connections (WritePredicate).
func Register(app *pocketbase.PocketBase) {
	// text binds no listener and mounts no protocol server; everything it
	// wires is in registerShared, so every app that loads the package runs
	// the same set of hooks and guards.
	registerShared(app)
}

// registerShared is the single source of truth for what the package wires.
func registerShared(app *pocketbase.PocketBase) {
	// What an OAuth token may reach in this package. Core knows nothing about
	// it until this runs; see oauth.Package for the shape.
	oauth.RegisterPackage(oauthPackage())

	// Read TINYCLD_EDIT_EVENT_WINDOW_MS once at boot. Lets e2e tests
	// shorten the 60s edit-event debounce window without per-test
	// surgery; production leaves the env unset and runs at the default.
	configureWindowFromEnv()

	offboard.RegisterReassignable(offboard.ReassignableRef{Collection: "text_comments", Field: "author"})

	// Personal automation rules on doc comments resolve their owner through
	// the document's participants; auto-detection would scope them to the
	// comment's author, which fires the wrong way round.
	registerAutomation()

	// Attach a blank docx server-side when a new document is created with no
	// file — the client just inserts the drive_items row (no Blob upload).
	blankfile.Register(app, docxMimeType, "document.docx", blankDOCX)

	runtime := NewRuntime()
	runtime.SetBootstrap(makeDocxBootstrap(app, runtime))

	// Cross-package version hooks: when drive snapshots a
	// drive_item_versions row for a document Text edits, call into the
	// text runtime to capture the live Y.Doc state (which carries the
	// protected roots — clientAuthors, clientFirstSeen, editEvents —
	// that the docx round-trip can't preserve). There is no restore step:
	// see makeSnapshotVersionHook. Registered before the
	// realtime block so a snapshot HTTP request that races with the very
	// first room creation finds the hook in place.
	registerVersionHooks(app, runtime)

	registerRealtime(app, runtime)

	// /api/text/render/:id — server-rendered HTML for previews +
	// print. Lives separately from the realtime registration because
	// it reads cold drive_item bytes, not live Y.Doc state. Mirrors
	// calc's registerAPI exactly.
	registerRenderAPI(app)

}

// registerRealtime plugs the text room kind into the broker. Separate from
// registerShared so a test can wire it against a test app.
//
// The broker owns the document's lifetime: it parks the Y.Doc when the
// room empties, reuses it on a reopen whose fingerprint still matches the
// stored file, and stores its full state in realtime_doc_checkpoints at
// eviction, read-only enter, drain and terminate. The SaveCoordinator
// still writes the docx on its own schedule.
func registerRealtime(app core.App, runtime *Runtime) {
	checkpoints := realtime.NewPocketBaseCheckpointStore(app)
	flush := makeProductionFlush(app, runtime)
	saveCoordinator := realtime.NewSaveCoordinator(app, flush)
	saveCoordinator.SetKind(roomKindText)

	realtime.RegisterRoomKindWith(app, roomKindText, realtime.RoomKindOptions{
		Authorize: makeAuthorize(app),
		// Anonymous editable-link visitors: admit only when the share
		// link is still live and grants edit. Mirrors calc.
		AuthorizeShare: func(claims realtime.ShareClaims, roomID string) error {
			return authorizeAnonShare(app, claims, roomID)
		},
		RuntimeProvider: runtime,
		Checkpoints:     checkpoints,
		Fingerprint:     driveItemFingerprint(app),
		FlushDirty:      saveCoordinator.FlushDirty,
		// Automatic versions: drive listens on core/editcheckpoint.
		EditCheckpoints: true,
		// Wrap OnRoomCreate so the runtime also gets a handle to the
		// *realtime.Room reference — the authorship stamper uses it to
		// broadcast server-originated delta updates back to peers via
		// Room.PublishDocUpdate. OnRoomCreate runs under the broker lock,
		// so it does no database work; the legacy comment conversion runs
		// from OnConnect instead.
		OnRoomCreate: func(roomID string, handle realtime.DocHandle, room *realtime.Room) {
			runtime.noteRoom(roomID, room)
			saveCoordinator.OnRoomCreate(roomID, handle, room)
		},
		OnDocUpdate: saveCoordinator.OnDocUpdate,
		// Server-side authorship stamping: after each accepted
		// MsgDocUpdate, inspect the payload for writing Yjs clientIDs
		// and stamp clientAuthors / clientFirstSeen for any ID we
		// haven't seen yet in this room. The stamper is the orchestration
		// layer that pulls together the probe (extractWritingClientIDs),
		// the writer (writeAuthorshipEntries),
		// and the broadcast (Room.PublishDocUpdate). See
		// authorship_stamper.go for the full flow.
		//
		// Composed with makeSuggestionDiscussionCleanup so a single
		// OnDocUpdateContent slot drives both: stamping fires first to
		// take care of authorship metadata, then the cleanup pass diffs
		// the suggestions Y.Map keyset against the previous snapshot
		// and soft-deletes any text_comments rows whose suggestion_id
		// matches a key that was just removed. Both run synchronously
		// on the broker's route goroutine; the stamper's work is bounded
		// by the cache short-circuit, and the cleanup's archive query
		// is indexed (idx_text_comments_suggestion), so the combined
		// overhead per frame stays in the low milliseconds.
		OnDocUpdateContent: composeOnDocUpdateContent(
			makeAuthorshipStamper(runtime),
			makeSuggestionDiscussionCleanup(app, runtime),
		),
		OnEmpty: func(roomID string) {
			saveCoordinator.OnRoomEmpty(roomID)
			runtime.forgetRoom(roomID)
		},
		ForceFlush: saveCoordinator.FlushNow,
		OnConnect:  makeOnConnect(app, runtime),
		// Server-side write gate: drop mutations from read-only
		// connections (viewer members; anon viewers once admitted). Reads
		// the flag cached by OnConnect (SetReadOnly) — pure in-memory, no
		// per-frame DB. Relies on OnConnect having run first, which it
		// always does (handshake precedes the frame read loop).
		WritePredicate: func(c *realtime.Client, _ string) bool {
			return !c.ReadOnly()
		},
		// Content-level reject: drop inbound updates that mutate the
		// server-stamped authorship Y.Doc roots (clientAuthors,
		// clientFirstSeen, editEvents). Without this, a hostile client
		// could forge authorship metadata before the server even gets a
		// chance to re-stamp on the next inbound mutation. See
		// suggestions_authz.go for the probe-based detection.
		UpdateContentValidator: validateUpdate,
	})

	// A deleted document leaves nothing behind: its parked Y.Doc is
	// closed and its checkpoint row removed.
	app.OnRecordAfterDeleteSuccess("drive_items").BindFunc(func(e *core.RecordEvent) error {
		if err := realtime.DropRoom(app, roomKindText, e.Record.Id); err != nil {
			app.Logger().Warn("text: checkpoint cleanup on drive_items delete failed",
				"itemID", e.Record.Id, "err", err)
		}
		return e.Next()
	})
}

// seedLayout names the Y.Doc layout the seed builds. A checkpoint saved
// under another layout does not match, so its room re-seeds from the stored
// file. Layout 2 writes each run of adjacent text as one YXmlText, which the
// client binding requires (see translate.SeedFromPMJSON); a layout-1
// checkpoint opens as a document no one can edit.
const seedLayout = "seed2"

// driveItemFingerprint identifies the stored file a room is seeded from,
// and the seed layout. Every save writes the file under a fresh random
// suffix, so the name alone changes whenever the content does — by this
// package's flush or by anything else (an upload, a version restore).
func driveItemFingerprint(app core.App) realtime.FingerprintFn {
	return func(roomID string) (string, error) {
		item, err := app.FindRecordById(driveItemsCollection, roomID)
		if err != nil {
			return "", fmt.Errorf("text: fingerprint of %s: %w", roomID, err)
		}
		return seedLayout + ":" + item.GetString("file"), nil
	}
}

// composeOnDocUpdateContent fans one realtime.OnDocUpdateContentFn slot
// into multiple callbacks. The broker only accepts a single callback in
// RoomKindOptions.OnDocUpdateContent; this helper composes the authorship
// stamper and the suggestion-discussion-cleanup hook (and any future
// per-update logic) into one invocation. Callbacks run sequentially in
// the order passed. A panicking callback would take down the broker
// goroutine — each underlying callback is responsible for its own
// recover, mirroring the pattern in textDocHandle.ApplyUpdate.
func composeOnDocUpdateContent(fns ...realtime.OnDocUpdateContentFn) realtime.OnDocUpdateContentFn {
	return func(roomID string, from *realtime.Client, payload []byte) {
		for _, fn := range fns {
			if fn != nil {
				fn(roomID, from, payload)
			}
		}
	}
}

// serverHelloPayload is the JSON body of the MsgServerHello frame
// the broker sends to each freshly-joined client. The shape is
// stable wire contract: the client decodes it via serverHelloSchema /
// typedServerHello in tinycld/text/hooks/useTextRoom.ts.
//
//   - ReadOnly toggles the editor between read-only and editable mode.
//     True for anyone who cannot write the document (!driveshare.CanWrite):
//     viewer and commentor roles, and anyone whose share role can't be
//     resolved (fail closed). An anonymous share-link visitor is read-only
//     unless the link has the editor role. False for owner/editor.
//   - CanComment shows the comments to the client and lets it add and
//     reply to them: true for owner, editor and commentor. A commentor
//     stays read-only on the document; a comment's anchor is stored on
//     its text_comments row, not in the document (comment_anchors.go).
//   - ImportWarnings is non-nil only for the connection that triggered
//     the bootstrap; later joiners on the same room see []. Each
//     warning is a {code, detail} pair the client renders as a
//     dismissable banner.
type serverHelloPayload struct {
	ReadOnly       bool                `json:"readOnly"`
	CanComment     bool                `json:"canComment"`
	ImportWarnings []importWarningJSON `json:"importWarnings"`
}

// importWarningJSON mirrors translate.Warning but pins the wire shape
// so the client decoder doesn't have to know about the full Go type
// (Warning.Context is omitted from the wire intentionally — v1 has no
// consumer for it and shipping nil/empty maps confuses the JS side).
type importWarningJSON struct {
	Code   string `json:"code"`
	Detail string `json:"detail,omitempty"`
}

// makeOnConnect returns a ServerHelloFn that builds the per-client
// MsgServerHello payload: { readOnly, canComment, importWarnings }.
//
// Pops importWarnings from the runtime so only the first joiner of a
// freshly-bootstrapped room sees them — that's by design; the
// warnings describe an import event that happened once at room start,
// and a later reload should see a clean slate.
//
// It first converts the room's legacy comment marks: the broker calls it
// outside its lock and before it reads this client's sync request, so the
// client syncs the converted document (comment_anchors.go).
func makeOnConnect(app core.App, runtime *Runtime) realtime.ServerHelloFn {
	return func(roomID string, conn *realtime.Client) ([]byte, error) {
		runtime.convertLegacyComments(app, roomID)
		readOnly := sharelink.ReadOnlyForConn(app, roomID, conn)
		// Cache on the connection so the broker's WritePredicate (hot
		// path, every MsgDocUpdate) is a pure field read, not a per-frame
		// DB query. The share/membership role can't change mid-session.
		conn.SetReadOnly(readOnly)
		warnings := runtime.PopImportWarnings(roomID)
		payload := serverHelloPayload{
			ReadOnly:       readOnly,
			CanComment:     canCommentForConn(app, roomID, conn),
			ImportWarnings: convertWarnings(warnings),
		}
		return json.Marshal(payload)
	}
}

// canCommentForConn reports whether the connection may read and add
// comments: an account whose role on the document is owner, editor or
// commentor. An anonymous share-link visitor may not: a text_comments row
// needs an author account, so a commentor link asks its visitor to sign in
// with a one-time email code first, and that visitor then connects with an
// account. Fails closed when the role cannot be resolved.
func canCommentForConn(app core.App, roomID string, conn *realtime.Client) bool {
	if conn.IsAnonymous() {
		return false
	}
	userID := conn.AuthID()
	if userID == "" {
		return false
	}
	role, err := driveshare.ResolveRole(app, userID, roomID)
	if err != nil {
		return false
	}
	return role.CanWrite() || role == driveshare.RoleCommentor
}

// convertWarnings maps the internal translate.Warning slice to the
// wire shape. Always returns a non-nil slice (possibly empty) so the
// JSON marshals as `[]` instead of `null` — keeps client decode
// branchless.
func convertWarnings(in []translate.Warning) []importWarningJSON {
	out := make([]importWarningJSON, len(in))
	for i, w := range in {
		out[i] = importWarningJSON{Code: string(w.Code), Detail: w.Detail}
	}
	return out
}
