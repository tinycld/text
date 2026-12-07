/// <reference path="../../tinycld/server/pb_data/types.d.ts" />
// Only the roles that may comment reach a document's comments over REST.
//
// The editor shows comments to owners, editors and commentors and hides
// them from viewers (hello.canComment, server/register.go
// canCommentForConn). The earlier rules (1782200000) let anyone with a
// share row list, view and create comments, so a viewer could read and post
// them through the REST API. List, view and create now require the
// document's creator, or the caller's own share row with role owner, editor
// or commentor. The `cs` alias binds the item, user and role conditions to
// the same drive_shares row, so a viewer does not pass on the strength of
// another user's commentor row.
//
// Update and delete stay author-only, as before.
migrate(
    app => {
        const enabled = '@request.auth.disabled != true'
        const authed = '@request.auth.id != ""'
        const isDocCreator = 'drive_item.created_by ?= @request.auth.id'
        const commentRole =
            '(@collection.drive_shares:cs.role ?= "owner" || ' +
            '@collection.drive_shares:cs.role ?= "editor" || ' +
            '@collection.drive_shares:cs.role ?= "commentor")'
        const mayComment =
            '(@collection.drive_shares:cs.item ?= drive_item && ' +
            `@collection.drive_shares:cs.user ?= @request.auth.id && ${commentRole})`
        const reachesComments = `(${isDocCreator} || ${mayComment})`
        const isAuthor = 'author = @request.auth.id'

        const col = app.findCollectionByNameOrId('text_comments')
        col.listRule = `${authed} && ${enabled} && ${reachesComments}`
        col.viewRule = `${authed} && ${enabled} && ${reachesComments}`
        col.createRule = `${authed} && ${enabled} && ${reachesComments} && ${isAuthor}`
        app.save(col)
    },
    app => {
        // Restore 1782200000's list/view/create rules.
        const enabled = '@request.auth.disabled != true'
        const authed = '@request.auth.id != ""'
        const isDocCreator = 'drive_item.created_by ?= @request.auth.id'
        const hasShare = 'drive_item.drive_shares_via_item.user ?= @request.auth.id'
        const reachesDoc = `(${isDocCreator} || ${hasShare})`
        const isAuthor = 'author = @request.auth.id'

        const col = app.findCollectionByNameOrId('text_comments')
        col.listRule = `${authed} && ${enabled} && ${reachesDoc}`
        col.viewRule = `${authed} && ${enabled} && ${reachesDoc}`
        col.createRule = `${authed} && ${enabled} && ${reachesDoc} && ${isAuthor}`
        app.save(col)
    }
)
