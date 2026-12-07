import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { login } from '../../tinycld/tests/e2e/helpers'
import {
    editorRoot,
    openMenubarMenu,
    uploadRtfAsDriveItem,
    waitForEditor,
} from './_menubar-helpers'

test.describe('Text — RTF round-trip', () => {
    test('opening an RTF drive item loads its content in the editor', async ({ page }) => {
        const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        const itemId = await uploadRtfAsDriveItem(`RtfOpen-${stamp}.rtf`)

        // The sign-in starts at the document and lands back on it: the page
        // load is login's own, with no second navigation.
        await login(page, { startAt: `/a/text/${itemId}` })
        await waitForEditor(page)

        // The fixture's heading + a unique searchable token must render —
        // proof the RTF was bridged to docx and walked into ProseMirror on
        // the server bootstrap.
        await expect(editorRoot(page).getByText('RTF Sample Heading').first()).toBeVisible()
        await expect(
            editorRoot(page)
                .getByText(/pineapple-quokka-4271/)
                .first()
        ).toBeVisible()
    })

    // The stored file of an RTF item stays RTF (the flush writes RTF back),
    // so the File menu must offer it as .rtf, not label it .docx.
    test('File → Download (.rtf) saves the stored RTF file', async ({ page }) => {
        const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        const itemId = await uploadRtfAsDriveItem(`RtfDownload-${stamp}.rtf`)

        await login(page, { startAt: `/a/text/${itemId}` })
        await waitForEditor(page)

        await openMenubarMenu(page, 'File')
        await expect(page.getByRole('menuitem', { name: 'Download (.docx)' })).toHaveCount(0)
        const downloadPromise = page.waitForEvent('download')
        await page.getByRole('menuitem', { name: 'Download (.rtf)' }).click()
        const download = await downloadPromise

        expect(download.suggestedFilename()).toMatch(/\.rtf$/)
        const body = readFileSync(await download.path(), 'utf-8')
        expect(body.startsWith('{\\rtf')).toBe(true)
    })
})
