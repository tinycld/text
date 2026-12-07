import { describe, expect, it } from 'vitest'
import { type CommentThreadRow, commentThreadsOf } from '../tinycld/text/lib/comment-threads'

// The comments drawer groups text_comments rows by comment_id. The same
// collection also holds the replies under a suggestion (suggestion_id set,
// each with a throwaway comment_id); those belong to the review drawer and
// must not show up as comment groups.

function row(over: Partial<CommentThreadRow> = {}): CommentThreadRow {
    return {
        id: over.id ?? 'r1',
        drive_item: 'd1',
        comment_id: over.comment_id ?? 'cm1',
        quoted_text: '',
        parent_comment: over.parent_comment ?? '',
        body: over.body ?? 'body',
        resolved_at: '',
        author: 'u1',
        author_name: 'Tester',
        created: over.created ?? '2026-01-01 00:00:00.000Z',
        suggestion_id: over.suggestion_id ?? '',
        anchor_start: '',
        anchor_end: '',
    }
}

describe('commentThreadsOf', () => {
    it('groups comment rows by comment_id', () => {
        const threads = commentThreadsOf([
            row({ id: 'root', comment_id: 'c1' }),
            row({ id: 'reply', comment_id: 'c1', parent_comment: 'root' }),
            row({ id: 'other', comment_id: 'c2' }),
        ])
        expect([...threads.keys()].sort()).toEqual(['c1', 'c2'])
        expect(threads.get('c1')).toHaveLength(1)
    })

    it('leaves out suggestion-discussion rows', () => {
        const threads = commentThreadsOf([
            row({ id: 'root', comment_id: 'c1' }),
            row({ id: 's-root', comment_id: 'throwaway1', suggestion_id: 'sug1' }),
            row({
                id: 's-reply',
                comment_id: 'throwaway2',
                suggestion_id: 'sug1',
                parent_comment: 's-root',
            }),
        ])
        expect([...threads.keys()]).toEqual(['c1'])
    })
})
