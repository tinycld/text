import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

// ProseMirror learns where a click put the caret from the browser's
// `selectionchange` event. The browser runs input events ahead of that
// queued event when the page is busy, as it is just after a document
// opens. A key pressed right after a click then acted on the old selection
// (the start of the document): Enter split the first heading and typed text
// landed there instead of on the clicked line.
//
// Before ProseMirror handles a key, this reads the DOM caret and, when it
// differs from the editor's text selection, moves the editor selection to
// it, so the key acts where the user sees the caret. It does nothing while
// an input method is composing, for a non-text selection (a node or table
// cell selection, which the DOM cannot express), or when the DOM caret is
// outside the editor.
export function syncSelectionFromDom(view: EditorView): void {
    if (view.composing) return
    const current = view.state.selection
    if (!(current instanceof TextSelection)) return
    const dom = view.dom.ownerDocument.getSelection()
    if (!dom?.anchorNode || !dom.focusNode) return
    if (!view.dom.contains(dom.anchorNode) || !view.dom.contains(dom.focusNode)) return
    let anchor: number
    let head: number
    try {
        anchor = view.posAtDOM(dom.anchorNode, dom.anchorOffset)
        head = view.posAtDOM(dom.focusNode, dom.focusOffset)
    } catch {
        return
    }
    if (current.anchor === anchor && current.head === head) return
    const doc = view.state.doc
    if (anchor < 0 || head < 0 || anchor > doc.content.size || head > doc.content.size) return
    const next = TextSelection.between(doc.resolve(anchor), doc.resolve(head))
    view.dispatch(view.state.tr.setSelection(next))
}

export const DomSelectionSync = Extension.create({
    name: 'tinycldDomSelectionSync',
    addProseMirrorPlugins() {
        return [
            new Plugin({
                key: new PluginKey('tinycld:dom-selection-sync'),
                props: {
                    handleDOMEvents: {
                        keydown: view => {
                            syncSelectionFromDom(view)
                            return false
                        },
                    },
                },
            }),
        ]
    },
})
