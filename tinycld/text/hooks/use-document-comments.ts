import { eq } from '@tanstack/db'
import { useLiveQuery } from '@tanstack/react-db'
import type { BaseCommentRow, Thread } from '@tinycld/core/lib/comments'
import { useStore } from '@tinycld/core/lib/pocketbase'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { type CommentThreadRow, commentThreadsOf } from '../lib/comment-threads'
import type { CommentAnchor } from '../lib/editor/comment-anchors'
import type { CommentPresenceSnapshot } from './comment-presence-store'
import type { DocumentCommentBridge } from './use-document-editor'

export type CommentRow = CommentThreadRow

// Compile-time guard: CommentRow must satisfy BaseCommentRow so it
// flows through the core thread helpers without coercion.
type _AssertBase = CommentRow extends BaseCommentRow ? true : never
const _checkBase: _AssertBase = true
void _checkBase

export interface DocumentCommentsResult {
    rows: CommentRow[]
    threadsByCommentId: Map<string, Thread<CommentRow>[]>
    getThread: (commentId: string) => Thread<CommentRow>[]
    // Comment ids whose anchor is gone from the document (the anchored
    // text was deleted). The PB row stays; the drawer marks the group
    // orphaned and falls back to `quoted_text` for context.
    orphanedCommentIds: Set<string>
    // The anchors stored on the root rows, for the editor to draw.
    anchors: CommentAnchor[]
}

// A disabled query has no data. One shared empty list keeps the memos
// below (and the anchors handed to the editor) stable across renders.
const NO_ROWS: CommentRow[] = []
const noPresence = () => null
const noSubscription = () => () => {}

// Subscribes to every text_comments row for a single document, then
// groups the comment rows (not suggestion-discussion rows) by comment_id
// once. Per-thread reads (getThread) come off the pre-built map, so each
// lookup is O(1).
//
// Wired at the screen level so all marks share one subscription.
// text_comments rows are scoped to a single drive_item. The PB rules
// (1796500001) let the item's creator read them, and anyone with an
// owner, editor or commentor share on the item (@collection.drive_shares:cs).
export function useDocumentComments(
    driveItemId: string,
    commentBridge: DocumentCommentBridge | null,
    options?: { disabled?: boolean }
): DocumentCommentsResult {
    const disabled = options?.disabled === true
    const [textCommentsCollection] = useStore('text_comments')
    // A null query short-circuits the subscription: a user who may not
    // comment (a viewer) never fetches text_comments rows, so they never
    // see that comments exist on the doc. See screens/[id].tsx.
    const { data: rows = NO_ROWS } = useLiveQuery({
        query: query =>
            disabled
                ? null
                : query
                      .from({ comment: textCommentsCollection })
                      .where(({ comment }) => eq(comment.drive_item, driveItemId)),
    })

    const presence = useSyncExternalStore(
        commentBridge?.subscribePresence ?? noSubscription,
        commentBridge?.getPresence ?? noPresence
    )

    const threads = useMemo(() => {
        const typedRows = rows as CommentRow[]
        const threadsByCommentId = commentThreadsOf(typedRows)
        const getThread = (commentId: string) => threadsByCommentId.get(commentId) ?? []
        const roots = typedRows.filter(isAnchoredRoot)
        return { rows: typedRows, threadsByCommentId, getThread, roots, anchors: anchorsOf(roots) }
    }, [rows])

    return useMemo(
        () => ({
            rows: threads.rows,
            threadsByCommentId: threads.threadsByCommentId,
            getThread: threads.getThread,
            orphanedCommentIds: orphanedIds(threads.roots, presence),
            anchors: threads.anchors,
        }),
        [threads, presence]
    )
}

// Hands the rows' anchors to the editor whenever they change. The editor
// is an outside system here, so this is an effect, not derived state.
export function useCommentAnchorSync(
    commentBridge: DocumentCommentBridge | null,
    anchors: CommentAnchor[]
) {
    useEffect(() => {
        commentBridge?.setAnchors(anchors)
    }, [commentBridge, anchors])
}

// The root row of an anchored comment thread. Suggestion-discussion rows
// share the collection but anchor to their suggestion, not to a range.
function isAnchoredRoot(row: CommentRow): boolean {
    return !row.parent_comment && !row.suggestion_id
}

function anchorsOf(roots: CommentRow[]): CommentAnchor[] {
    const anchors: CommentAnchor[] = []
    for (const row of roots) {
        if (!row.anchor_start || !row.anchor_end) continue
        anchors.push({ commentId: row.comment_id, start: row.anchor_start, end: row.anchor_end })
    }
    return anchors
}

// A root row with an anchor is orphaned once the editor has that anchor
// and cannot place it. A root row without one either depends on a legacy
// mark or never had a range (a comment made from the command line); it is
// orphaned only when its mark was seen in this session and is gone now.
// Nothing is orphaned before the editor first reports.
function orphanedIds(roots: CommentRow[], presence: CommentPresenceSnapshot | null): Set<string> {
    const orphaned = new Set<string>()
    if (!presence) return orphaned
    for (const row of roots) {
        const id = row.comment_id
        if (presence.present.has(id)) continue
        const hasAnchor = Boolean(row.anchor_start && row.anchor_end)
        const lost = hasAnchor ? presence.anchored.has(id) : presence.seen.has(id)
        if (lost) orphaned.add(id)
    }
    return orphaned
}
