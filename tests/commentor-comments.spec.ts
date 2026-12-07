import { type Browser, expect, type Page, test } from '@playwright/test'
import { loginAs, TEST_USER_PASSWORD, TEST_USER_USERNAME } from '../../tinycld/tests/e2e/helpers'
import { trackRealtimeClients } from '../../tinycld/tests/e2e/realtime-release'
import {
    editorRoot,
    FEATURE_DOC_HEADING,
    PB_URL,
    uniqueDocName,
    uploadDocxAsDriveItem,
    waitForEditor,
} from './_menubar-helpers'
import { createSecondUser, type SecondUser, shareDriveItemWith } from './helpers/seed-multi-user'

// A commentor reads a document and comments on it, but never edits it.
// A comment's anchor is stored on its text_comments row (two Yjs relative
// positions), not in the document, so commenting needs no document write
// and the commentor's connection stays read-only.
//
// The last test covers documents saved before that change, whose comments
// are anchored by a `tinycldComment` mark in the document. It takes the
// superuser-seed exception for one write: such a comment can only be made
// by the previous app version, which no longer exists, so the spec writes
// the old mark through the owner's editor and seeds the matching
// text_comments row (with no stored anchor) as the superuser. It does not
// cover creating a comment; the tests above do that through the UI.

const ADMIN_EMAIL = process.env.ADMIN_USER_LOGIN ?? 'admin@tinycld.org'
const ADMIN_PASSWORD = process.env.ADMIN_USER_PW ?? 'AdminPass1234!'

async function openAs(
    browser: Browser,
    itemId: string,
    identifier: string,
    password: string
): Promise<Page> {
    const context = await browser.newContext()
    trackRealtimeClients(context)
    const page = await context.newPage()
    // The sign-in starts at the document and lands back on it, so the page
    // loads once, in loginAs, with no second navigation.
    await loginAs(page, identifier, password, { startAt: `/a/text/${itemId}` })
    await waitForEditor(page)
    await expect(editorRoot(page).getByText(FEATURE_DOC_HEADING).first()).toBeVisible()
    return page
}

function commentedText(page: Page) {
    return editorRoot(page).locator('span.tinycld-comment')
}

async function openComments(page: Page) {
    // The label reads "Comments (n open)" once a thread is open.
    await page.getByRole('button', { name: /^Comments/ }).click()
}

async function sharedDoc(
    label: string,
    role: 'commentor' | 'viewer'
): Promise<{ itemId: string; bob: SecondUser }> {
    const itemId = await uploadDocxAsDriveItem(uniqueDocName(label))
    const bob = await createSecondUser(label)
    await shareDriveItemWith(itemId, bob, role)
    return { itemId, bob }
}

test.describe('Text — Commentor comments', () => {
    test('a commentor adds a comment and the owner sees it anchored', async ({ browser }) => {
        const { itemId, bob } = await sharedDoc('commentor-adds', 'commentor')
        const alice = await openAs(browser, itemId, TEST_USER_USERNAME, TEST_USER_PASSWORD)
        const bobPage = await openAs(browser, itemId, bob.username, bob.password)
        try {
            // Select the heading in Bob's read-only editor and comment on it.
            await editorRoot(bobPage)
                .getByText(FEATURE_DOC_HEADING)
                .first()
                .click({ clickCount: 3 })
            await bobPage.getByRole('button', { name: 'New comment' }).click()
            const composer = bobPage.getByRole('textbox', { name: 'body' }).first()
            await composer.fill('commentor thought')
            await bobPage.getByRole('button', { name: 'Comment', exact: true }).click()

            await expect(bobPage.getByText('commentor thought').last()).toBeVisible()
            await expect(commentedText(bobPage)).toContainText(FEATURE_DOC_HEADING)

            // The owner gets the anchor with the row and draws it over the
            // same text.
            await expect(commentedText(alice)).toContainText(FEATURE_DOC_HEADING)
            await openComments(alice)
            await expect(alice.getByText('commentor thought').last()).toBeVisible()
            await expect(alice.getByRole('button', { name: 'Show open comments' })).toContainText(
                '(1)'
            )
            await expect(alice.getByRole('button', { name: 'Show orphaned comments' })).toHaveCount(
                0
            )

            // The commentor can reply in the thread.
            await bobPage.getByRole('textbox', { name: 'body' }).first().fill('commentor reply')
            await bobPage.getByRole('button', { name: 'Reply', exact: true }).click()
            await expect(alice.getByText('commentor reply')).toBeVisible()
        } finally {
            await alice.context().close()
            await bobPage.context().close()
        }
    })

    test('a commentor cannot edit the document', async ({ browser }) => {
        const { itemId, bob } = await sharedDoc('commentor-no-edit', 'commentor')
        const alice = await openAs(browser, itemId, TEST_USER_USERNAME, TEST_USER_PASSWORD)
        const bobPage = await openAs(browser, itemId, bob.username, bob.password)
        try {
            await expect(editorRoot(bobPage)).toHaveAttribute('contenteditable', 'false')

            const bobMarker = `commentor-typed-${Date.now()}`
            await editorRoot(bobPage).getByText(FEATURE_DOC_HEADING).first().click()
            await bobPage.keyboard.type(bobMarker)

            // Alice's edit reaching Bob proves the room is live, so Bob's
            // keystrokes would have arrived by now had they been sent.
            const aliceMarker = `owner-typed-${Date.now()}`
            await editorRoot(alice).click()
            const meta = process.platform === 'darwin' ? 'Meta' : 'Control'
            await alice.keyboard.press(`${meta}+End`)
            await alice.keyboard.type(` ${aliceMarker}`)
            await expect(editorRoot(bobPage).getByText(aliceMarker)).toBeVisible()

            await expect(editorRoot(bobPage).getByText(bobMarker)).toHaveCount(0)
            await expect(editorRoot(alice).getByText(bobMarker)).toHaveCount(0)
        } finally {
            await alice.context().close()
            await bobPage.context().close()
        }
    })

    test('a comment anchored by a legacy mark still shows', async ({ browser }) => {
        const { itemId, bob } = await sharedDoc('commentor-legacy-mark', 'commentor')
        const commentId = `legacy${Date.now()}`
        const alice = await openAs(browser, itemId, TEST_USER_USERNAME, TEST_USER_PASSWORD)
        try {
            await writeLegacyMark(alice, FEATURE_DOC_HEADING, commentId)
            await seedLegacyCommentRow(itemId, commentId, 'comment from before')

            // Before the server converts it, the editor reads the mark.
            await expect(
                alice.locator(`span[data-comment-id="${commentId}"]`).first()
            ).toBeVisible()
            await openComments(alice)
            await expect(alice.getByText('comment from before').last()).toBeVisible()
            await expect(alice.getByRole('button', { name: 'Show open comments' })).toContainText(
                '(1)'
            )
            await expect(alice.getByRole('button', { name: 'Show orphaned comments' })).toHaveCount(
                0
            )
        } finally {
            // Closing the only client empties the room; the next one to
            // open the document reopens it, and the server converts the
            // mark into an anchor on the row.
            await alice.context().close()
        }

        const bobPage = await openAs(browser, itemId, bob.username, bob.password)
        try {
            await expect(commentedText(bobPage)).toContainText(FEATURE_DOC_HEADING)
            await expect.poll(() => storedAnchor(commentId)).not.toBe('')
            await openComments(bobPage)
            await expect(bobPage.getByText('comment from before').last()).toBeVisible()
            await expect(bobPage.getByRole('button', { name: 'Show open comments' })).toContainText(
                '(1)'
            )
            await expect(
                bobPage.getByRole('button', { name: 'Show orphaned comments' })
            ).toHaveCount(0)
        } finally {
            await bobPage.context().close()
        }
    })
})

test.describe('Text — Viewer and comments', () => {
    // A viewer takes no part in comments: no comments button, no new-comment
    // button, and no "Add comment" row (not even a disabled one) in the
    // right-click menu.
    test('a viewer gets no comment affordances', async ({ browser }) => {
        const { itemId, bob } = await sharedDoc('viewer-no-comments', 'viewer')
        const bobPage = await openAs(browser, itemId, bob.username, bob.password)
        try {
            await editorRoot(bobPage)
                .getByText(FEATURE_DOC_HEADING)
                .first()
                .click({ button: 'right' })
            await expect(bobPage.getByRole('menuitem', { name: 'Copy' })).toBeVisible()
            await expect(bobPage.getByRole('menuitem', { name: 'Add comment' })).toHaveCount(0)
            await expect(bobPage.getByRole('button', { name: 'New comment' })).toHaveCount(0)
            await expect(bobPage.getByRole('button', { name: /^Comments/ })).toHaveCount(0)
        } finally {
            await bobPage.context().close()
        }
    })
})

// Writes a legacy `tinycldComment` mark over the first occurrence of `text`,
// as the previous app version did, through the owner's editor (the dev
// window hook useDevTiptapEditorWindowHook in screens/[id].tsx).
async function writeLegacyMark(page: Page, text: string, commentId: string) {
    await page.evaluate(
        ({ text, commentId }) => {
            interface PMNode {
                isText: boolean
                text?: string
            }
            interface DevEditor {
                state: {
                    doc: { descendants: (fn: (node: PMNode, pos: number) => boolean) => void }
                }
                chain: () => {
                    setTextSelection: (range: { from: number; to: number }) => {
                        setMark: (
                            name: string,
                            attrs: Record<string, string>
                        ) => { run: () => boolean }
                    }
                }
            }
            const editor = (window as unknown as { __tinyTextEditor?: DevEditor }).__tinyTextEditor
            if (!editor) throw new Error('dev editor hook missing')
            let from = -1
            editor.state.doc.descendants((node, pos) => {
                if (from >= 0) return false
                const index = node.isText ? (node.text ?? '').indexOf(text) : -1
                if (index >= 0) from = pos + index
                return true
            })
            if (from < 0) throw new Error(`"${text}" not in the document`)
            editor
                .chain()
                .setTextSelection({ from, to: from + text.length })
                .setMark('tinycldComment', { commentId })
                .run()
        },
        { text, commentId }
    )
}

async function superuserToken(): Promise<string> {
    const res = await fetch(`${PB_URL}/api/collections/_superusers/auth-with-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
    })
    if (!res.ok) throw new Error(`Superuser auth failed: ${res.status}`)
    return ((await res.json()) as { token: string }).token
}

async function testUserId(): Promise<string> {
    const res = await fetch(`${PB_URL}/api/collections/users/auth-with-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: TEST_USER_USERNAME, password: TEST_USER_PASSWORD }),
    })
    if (!res.ok) throw new Error(`Test user auth failed: ${res.status}`)
    return ((await res.json()) as { record: { id: string } }).record.id
}

// The superuser-seed exception (see the header): the row the previous app
// version wrote for a legacy-marked comment, with no stored anchor.
async function seedLegacyCommentRow(itemId: string, commentId: string, body: string) {
    const token = await superuserToken()
    const author = await testUserId()
    const res = await fetch(`${PB_URL}/api/collections/text_comments/records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: token },
        body: JSON.stringify({
            drive_item: itemId,
            comment_id: commentId,
            quoted_text: '',
            body,
            author,
            author_name: 'Test User',
        }),
    })
    if (!res.ok) throw new Error(`Seed text_comments row failed: ${res.status} ${await res.text()}`)
}

// Read-only assertion: the root row's stored anchor start, '' when none.
async function storedAnchor(commentId: string): Promise<string> {
    const token = await superuserToken()
    const filter = encodeURIComponent(`comment_id='${commentId}' && parent_comment=''`)
    const res = await fetch(`${PB_URL}/api/collections/text_comments/records?filter=${filter}`, {
        headers: { Authorization: token },
    })
    if (!res.ok) return ''
    const { items } = (await res.json()) as { items: { anchor_start?: string }[] }
    return items[0]?.anchor_start ?? ''
}
