import { Extension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import {
    absolutePositionToRelativePosition,
    relativePositionToAbsolutePosition,
    ySyncPluginKey,
} from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { findLegacyCommentRange, snapshotCommentIds } from './comment-mark'

// Comment anchors live on the comment, not in the document. The root
// text_comments row of a thread stores two Yjs relative positions
// (anchor_start / anchor_end, base64 of Y.encodeRelativePosition). This
// extension resolves them against the shared document and draws each range
// as an inline decoration, so adding a comment never writes to the
// document: a commentor, who is read-only on the document, can comment.
//
// A relative position names a character, not an offset, so the range
// follows concurrent edits the way the old mark did. Documents written
// before this still carry `tinycldComment` marks (comment-mark.ts); the
// server moves them onto the rows when a room opens, and until then the
// lookups below read the marks too.

export interface CommentAnchor {
    commentId: string
    start: string
    end: string
}

export interface CommentRange {
    commentId: string
    from: number
    to: number
}

// What the editor knows about the comments it was given: `anchored` holds
// the ids it has an anchor for, `present` the ids whose range is in the
// document now (anchor or legacy mark). An anchored id that is not present
// lost its text.
export interface CommentPresence {
    anchored: ReadonlySet<string>
    present: ReadonlySet<string>
}

// The selection a new comment anchors to, captured before the composer
// opens (opening it moves focus out of the editor).
export interface CommentSelection {
    from: number
    to: number
    anchor: { start: string; end: string }
    // The selected text, for the row's quoted_text (shown when the anchor
    // is lost). Capped to the column's length.
    text: string
}

// text_comments.quoted_text max length.
const QUOTED_TEXT_MAX = 280

interface AnchorState {
    anchors: readonly CommentAnchor[]
    ranges: readonly CommentRange[]
    decorations: DecorationSet
}

interface AnchorMeta {
    anchors: readonly CommentAnchor[]
}

interface SyncState {
    doc: Y.Doc
    type: Y.XmlFragment
    mapping: Parameters<typeof relativePositionToAbsolutePosition>[3]
}

export const commentAnchorsKey = new PluginKey<AnchorState>('tinycld:comment-anchors')

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        tinycldCommentAnchors: {
            setCommentAnchors: (anchors: readonly CommentAnchor[]) => ReturnType
        }
    }
}

function sameAnchors(a: readonly CommentAnchor[], b: readonly CommentAnchor[]): boolean {
    if (a.length !== b.length) return false
    return a.every(
        (anchor, i) =>
            anchor.commentId === b[i].commentId &&
            anchor.start === b[i].start &&
            anchor.end === b[i].end
    )
}

function syncState(state: EditorState): SyncState | null {
    const y = ySyncPluginKey.getState(state) as
        | { doc?: Y.Doc; type?: Y.XmlFragment; binding?: { mapping?: SyncState['mapping'] } }
        | undefined
    if (!y?.doc || !y.type || !y.binding?.mapping) return null
    return { doc: y.doc, type: y.type, mapping: y.binding.mapping }
}

function toBase64(bytes: Uint8Array): string {
    let binary = ''
    for (const b of bytes) binary += String.fromCharCode(b)
    return btoa(binary)
}

function fromBase64(text: string): Uint8Array | null {
    try {
        const binary = atob(text)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
        return bytes
    } catch {
        return null
    }
}

function resolvePosition(sync: SyncState, encoded: string): number | null {
    const bytes = fromBase64(encoded)
    if (!bytes) return null
    try {
        const rel = Y.decodeRelativePosition(bytes)
        return relativePositionToAbsolutePosition(sync.doc, sync.type, rel, sync.mapping)
    } catch {
        return null
    }
}

// A range that no longer holds any inline content (its text was deleted,
// leaving at most empty blocks) has lost its anchor.
function holdsInlineContent(doc: ProseMirrorNode, from: number, to: number): boolean {
    if (from >= to) return false
    let found = false
    doc.nodesBetween(from, to, node => {
        if (found) return false
        if (node.isInline) {
            found = true
            return false
        }
        return true
    })
    return found
}

function resolveAnchors(state: EditorState, anchors: readonly CommentAnchor[]): CommentRange[] {
    const sync = syncState(state)
    if (!sync) return []
    const size = state.doc.content.size
    const ranges: CommentRange[] = []
    for (const anchor of anchors) {
        const from = resolvePosition(sync, anchor.start)
        const to = resolvePosition(sync, anchor.end)
        if (from == null || to == null) continue
        const clampedFrom = Math.max(0, Math.min(from, size))
        const clampedTo = Math.max(0, Math.min(to, size))
        if (!holdsInlineContent(state.doc, clampedFrom, clampedTo)) continue
        ranges.push({ commentId: anchor.commentId, from: clampedFrom, to: clampedTo })
    }
    return ranges
}

// A local edit is already in the document but not yet in the Yjs document
// when the plugin state updates, so resolving the anchors then would read
// stale positions. Local edits map the resolved ranges instead; a remote
// (or undo) change resolves them again, from the Yjs document it came from.
// Both sides keep a character typed at the start inside the range and one
// typed at the end outside it, as the relative positions do.
function mapRanges(ranges: readonly CommentRange[], tr: Transaction): CommentRange[] {
    const out: CommentRange[] = []
    for (const r of ranges) {
        const from = tr.mapping.map(r.from, -1)
        const to = tr.mapping.map(r.to, -1)
        if (holdsInlineContent(tr.doc, from, to)) out.push({ commentId: r.commentId, from, to })
    }
    return out
}

function buildDecorations(doc: ProseMirrorNode, ranges: readonly CommentRange[]): DecorationSet {
    if (ranges.length === 0) return DecorationSet.empty
    return DecorationSet.create(
        doc,
        ranges.map(r =>
            Decoration.inline(r.from, r.to, {
                class: 'tinycld-comment',
                'data-comment-id': r.commentId,
            })
        )
    )
}

function nextState(tr: Transaction, prev: AnchorState, newState: EditorState): AnchorState {
    const meta = tr.getMeta(commentAnchorsKey) as AnchorMeta | undefined
    const ySync = tr.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean } | undefined
    if (meta || ySync?.isChangeOrigin) {
        const anchors = meta?.anchors ?? prev.anchors
        const ranges = resolveAnchors(newState, anchors)
        return { anchors, ranges, decorations: buildDecorations(newState.doc, ranges) }
    }
    if (!tr.docChanged) return prev
    const ranges = mapRanges(prev.ranges, tr)
    return { anchors: prev.anchors, ranges, decorations: buildDecorations(tr.doc, ranges) }
}

export const CommentAnchors = Extension.create({
    name: 'tinycldCommentAnchors',
    addCommands() {
        return {
            setCommentAnchors:
                anchors =>
                ({ tr, state, dispatch }) => {
                    if (!dispatch) return true
                    // The screen re-sends the anchors after every render, and
                    // every transaction re-renders it: dispatching for an
                    // unchanged list would loop without end.
                    const current = commentAnchorsKey.getState(state)?.anchors ?? []
                    if (sameAnchors(current, anchors)) {
                        tr.setMeta('preventDispatch', true)
                        return true
                    }
                    tr.setMeta(commentAnchorsKey, { anchors } satisfies AnchorMeta)
                    tr.setMeta('addToHistory', false)
                    return true
                },
        }
    },
    addProseMirrorPlugins() {
        return [
            new Plugin<AnchorState>({
                key: commentAnchorsKey,
                state: {
                    init: () => ({ anchors: [], ranges: [], decorations: DecorationSet.empty }),
                    apply: (tr, prev, _oldState, newState) => nextState(tr, prev, newState),
                },
                props: {
                    decorations: state => commentAnchorsKey.getState(state)?.decorations,
                },
            }),
        ]
    },
})

// anchorForRange encodes a document range as a comment anchor, or null
// when the editor is not bound to its Yjs document.
export function anchorForRange(
    state: EditorState,
    from: number,
    to: number
): { start: string; end: string } | null {
    const sync = syncState(state)
    if (!sync) return null
    const start = absolutePositionToRelativePosition(from, sync.type, sync.mapping)
    const end = absolutePositionToRelativePosition(to, sync.type, sync.mapping)
    return {
        start: toBase64(Y.encodeRelativePosition(start)),
        end: toBase64(Y.encodeRelativePosition(end)),
    }
}

// commentSelection captures the current selection for a new comment, or
// null when nothing is selected.
export function commentSelection(state: EditorState): CommentSelection | null {
    const { from, to, empty } = state.selection
    if (empty) return null
    const anchor = anchorForRange(state, from, to)
    if (!anchor) return null
    const text = state.doc.textBetween(from, to, ' ').slice(0, QUOTED_TEXT_MAX)
    return { from, to, anchor, text }
}

// findCommentRange returns a comment's range in the document: its anchor
// first, then a legacy mark.
export function findCommentRange(
    state: EditorState,
    commentId: string
): { from: number; to: number } | null {
    const ranges = commentAnchorsKey.getState(state)?.ranges ?? []
    const range = ranges.find(r => r.commentId === commentId)
    if (range) return { from: range.from, to: range.to }
    return findLegacyCommentRange(state.doc, commentId)
}

export function commentPresence(state: EditorState): CommentPresence {
    const pluginState = commentAnchorsKey.getState(state)
    const anchored = new Set((pluginState?.anchors ?? []).map(a => a.commentId))
    const present = snapshotCommentIds(state.doc)
    for (const r of pluginState?.ranges ?? []) present.add(r.commentId)
    return { anchored, present }
}

export function samePresence(a: CommentPresence | null, b: CommentPresence): boolean {
    if (!a) return false
    return sameSet(a.anchored, b.anchored) && sameSet(a.present, b.present)
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
    if (a.size !== b.size) return false
    for (const id of a) if (!b.has(id)) return false
    return true
}
