// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { afterEach, describe, expect, it } from 'vitest'
import { DomSelectionSync } from '~/tinycld/text/lib/editor/dom-selection-sync'

// A click places the caret in the DOM; ProseMirror reads it on the
// browser's `selectionchange` event. When a key arrives before that event
// is delivered (the browser runs input ahead of a queued selectionchange
// while the page is busy), the key acts on the old selection: Enter split
// the document's first heading instead of the clicked line. These tests set
// the DOM caret without a selectionchange and then send the key.

const editors: Editor[] = []

afterEach(() => {
    window.removeEventListener('selectionchange', stopSelectionChange, true)
    for (const editor of editors.splice(0)) editor.destroy()
    document.body.innerHTML = ''
})

function makeEditor(withSync: boolean): Editor {
    const element = document.createElement('div')
    document.body.appendChild(element)
    const editor = new Editor({
        element,
        extensions: [StarterKit, ...(withSync ? [DomSelectionSync] : [])],
        content: '<h1>Title</h1><p>Body line</p>',
    })
    editors.push(editor)
    return editor
}

// happy-dom delivers selectionchange at once, so the test stops the event in
// the capture phase on window, before ProseMirror's listener on the document,
// to stand in for the browser delivering the event late.
function holdSelectionChange() {
    window.addEventListener('selectionchange', stopSelectionChange, true)
}

function stopSelectionChange(event: Event) {
    event.stopImmediatePropagation()
}

// Puts the DOM caret at the end of the paragraph's text without telling
// ProseMirror, as a click whose selectionchange has not arrived yet.
function placeDomCaretAtParagraphEnd(editor: Editor) {
    const text = editor.view.dom.querySelector('p')?.firstChild
    if (!text) throw new Error('no paragraph text')
    holdSelectionChange()
    const selection = document.getSelection()
    selection?.removeAllRanges()
    const range = document.createRange()
    range.setStart(text, text.textContent?.length ?? 0)
    range.collapse(true)
    selection?.addRange(range)
}

function pressEnter(editor: Editor) {
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
}

describe('DomSelectionSync', () => {
    it('makes a key act at the DOM caret ProseMirror has not read yet', () => {
        const editor = makeEditor(true)
        editor.view.focus()
        placeDomCaretAtParagraphEnd(editor)

        pressEnter(editor)

        expect(editor.getHTML()).toBe('<h1>Title</h1><p>Body line</p><p></p>')
    })

    it('leaves the selection alone when the DOM caret is outside the editor', () => {
        const editor = makeEditor(true)
        const before = editor.state.selection.toJSON()
        const outside = document.createElement('span')
        outside.textContent = 'outside'
        document.body.appendChild(outside)
        document.getSelection()?.collapse(outside.firstChild, 2)

        editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))

        expect(editor.state.selection.toJSON()).toEqual(before)
    })
})
