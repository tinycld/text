import { type CommentPresence, samePresence } from '../lib/editor/comment-anchors'

// The editor's latest comment presence, plus `seen`: every id that has
// been present since the editor opened. A comment with no stored anchor (a
// legacy mark not yet converted, or a comment made from the command line,
// which has no range at all) is orphaned only once it was seen and then
// went missing; one never seen has no range to lose.
export interface CommentPresenceSnapshot extends CommentPresence {
    seen: ReadonlySet<string>
}

// Host-side holder for that snapshot, read with useSyncExternalStore. The
// web bridge fills it from editor transactions; the native bridge from the
// WebView's `comment.presence` messages.
export interface CommentPresenceStore {
    get: () => CommentPresenceSnapshot | null
    set: (next: CommentPresence) => void
    subscribe: (listener: () => void) => () => void
}

export function createCommentPresenceStore(): CommentPresenceStore {
    let current: CommentPresenceSnapshot | null = null
    const listeners = new Set<() => void>()
    return {
        get: () => current,
        set: next => {
            if (samePresence(current, next)) return
            const seen = new Set(current?.seen)
            for (const id of next.present) seen.add(id)
            current = { anchored: next.anchored, present: next.present, seen }
            for (const listener of listeners) listener()
        },
        subscribe: listener => {
            listeners.add(listener)
            return () => {
                listeners.delete(listener)
            }
        },
    }
}
