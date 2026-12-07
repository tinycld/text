import { buildThreads, groupCommentsByKey, type Thread } from '@tinycld/core/lib/comments'
import type { TextComments } from '../types'

// Subset of TextComments the comments UI reads. Compatible with the pbtsdb
// row shape so liveQuery results pass through unchanged.
export type CommentThreadRow = Pick<
    TextComments,
    | 'id'
    | 'drive_item'
    | 'comment_id'
    | 'quoted_text'
    | 'parent_comment'
    | 'body'
    | 'resolved_at'
    | 'author'
    | 'author_name'
    | 'created'
    | 'suggestion_id'
    | 'anchor_start'
    | 'anchor_end'
>

// commentThreadsOf groups a document's comment rows into threads keyed by
// comment_id, the group key the comments drawer shows. Replies under a
// suggestion share the collection (suggestion_id set, each with a throwaway
// comment_id); they belong to the review drawer, so they are left out.
export function commentThreadsOf(
    rows: CommentThreadRow[]
): Map<string, Thread<CommentThreadRow>[]> {
    const comments = rows.filter(r => !r.suggestion_id)
    const byCommentId = groupCommentsByKey(comments, r => r.comment_id)
    const threads = new Map<string, Thread<CommentThreadRow>[]>()
    for (const [commentId, group] of byCommentId) {
        threads.set(commentId, buildThreads(group))
    }
    return threads
}
