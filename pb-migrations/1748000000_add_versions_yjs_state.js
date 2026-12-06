/// <reference path="../../../server/pb_data/types.d.ts" />
migrate(
    app => {
        const versions = app.findCollectionByNameOrId('drive_item_versions')

        // yjs_state: full Yjs state (v1 update encoding, written by the
        // server's ycrdt.EncodeStateAsUpdate in version_hooks.go) captured
        // at version-save time when the room is live. No restore step
        // reads it: a restore writes the docx in `file`, which stays the
        // authoritative and human-readable form.
        versions.fields.add(
            new Field({
                id: 'drv_ver_yjs_state',
                name: 'yjs_state',
                type: 'file',
                required: false,
                maxSelect: 1,
                maxSize: 104857600, // 100 MiB — exactly matches the docx blob cap (drv_ver_file) so a Yjs snapshot is never rejected when the docx fit
            })
        )

        // version_metadata: JSON describing the snapshot's contributors,
        // open-suggestion count, and the doc schema version. Used by
        // the version browser to render contributor avatars and the
        // open-suggestions badge without loading the snapshot.
        // Shape:
        //   { suggestionsOpen: number, authors: string[], schemaVersion: number }
        versions.fields.add(
            new Field({
                id: 'drv_ver_metadata',
                name: 'version_metadata',
                type: 'json',
                required: false,
                maxSize: 100 * 1024,
            })
        )

        app.save(versions)
    },
    app => {
        const versions = app.findCollectionByNameOrId('drive_item_versions')
        versions.fields.removeById('drv_ver_yjs_state')
        versions.fields.removeById('drv_ver_metadata')
        app.save(versions)
    }
)
