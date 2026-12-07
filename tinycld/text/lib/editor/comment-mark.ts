import { Mark } from '@tiptap/core'

// The mark comments were anchored with before anchors moved onto the
// text_comments rows (comment-anchors.ts). Nothing adds it any more, but it
// stays in the schema: documents saved before carry it, and y-prosemirror
// drops a mark the schema does not know. The server removes these marks
// when a room opens and stores each anchor on its row
// (server/comment_anchors.go); until then the editor reads them as anchors.
//
// renderHTML gives the marked text the same `tinycld-comment` span and
// `data-comment-id` attribute a decoration gets, so it looks and responds
// to a tap the same way. parseHTML must round-trip the commentId, or a peer
// that re-parses the mark loses it.

export const CommentMark = Mark.create({
    name: 'tinycldComment',
    inclusive: false,
    excludes: '',
    keepOnSplit: true,
    addAttributes() {
        return {
            commentId: {
                default: null,
                parseHTML: el => el.getAttribute('data-comment-id'),
                renderHTML: attrs => {
                    if (!attrs.commentId) return {}
                    return { 'data-comment-id': attrs.commentId as string }
                },
            },
        }
    },
    parseHTML() {
        return [{ tag: 'span[data-comment-id]' }]
    },
    renderHTML({ HTMLAttributes }) {
        return ['span', { ...HTMLAttributes, class: 'tinycld-comment' }, 0]
    },
})

// findLegacyCommentRange returns the first range a legacy mark gives the
// comment, or null.
export function findLegacyCommentRange(
    doc: ProseDoc,
    commentId: string
): { from: number; to: number } | null {
    let found: { from: number; to: number } | null = null
    doc.descendants((node, pos) => {
        if (found) return false
        for (const mark of node.marks) {
            if (mark.type.name !== 'tinycldComment') continue
            if (mark.attrs.commentId !== commentId) continue
            found = { from: pos, to: pos + node.nodeSize }
            return false
        }
        return true
    })
    return found
}

// Snapshots the set of commentIds present on legacy marks in the doc.
export function snapshotCommentIds(doc: ProseDoc): Set<string> {
    const ids = new Set<string>()
    doc.descendants(node => {
        for (const mark of node.marks) {
            if (mark.type.name !== 'tinycldComment') continue
            const id = mark.attrs.commentId as string | null
            if (id) ids.add(id)
        }
        return true
    })
    return ids
}

interface ProseNode {
    nodeSize: number
    readonly marks: ReadonlyArray<{ type: { name: string }; attrs: Record<string, unknown> }>
}

interface ProseDoc {
    descendants(fn: (node: ProseNode, pos: number) => boolean | undefined): void
}
