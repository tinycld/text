/// <reference path="../../tinycld/server/pb_data/types.d.ts" />
// Comment anchors move out of the document and onto the comment row.
//
// A comment used to be anchored by a `tinycldComment` mark inside the shared
// document. Adding one therefore wrote to the document, so a commentor (who
// may read but never edit) could not comment at all. Now the root row of a
// thread carries its anchor as two Yjs relative positions, base64-encoded:
// `anchor_start` and `anchor_end`. The editor resolves them against the
// document and draws the range as a decoration; nothing is written to the
// document.
//
// Existing threads keep their marks until the server converts them: when a
// document's realtime room opens, the server writes these two fields for each
// marked thread and removes the marks (server/comment_anchors.go). Until then
// the editor still reads the marks.
migrate(
    app => {
        const col = app.findCollectionByNameOrId('text_comments')
        col.fields.add(
            new Field({
                id: 'tc_anchor_start',
                name: 'anchor_start',
                type: 'text',
                required: false,
                max: 256,
            })
        )
        col.fields.add(
            new Field({
                id: 'tc_anchor_end',
                name: 'anchor_end',
                type: 'text',
                required: false,
                max: 256,
            })
        )
        app.save(col)
    },
    app => {
        const col = app.findCollectionByNameOrId('text_comments')
        col.fields.removeById('tc_anchor_start')
        col.fields.removeById('tc_anchor_end')
        app.save(col)
    }
)
