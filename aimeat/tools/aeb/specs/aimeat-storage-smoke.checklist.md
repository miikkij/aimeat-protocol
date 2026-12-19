# aimeat-storage: checklist for a check by hand

Sign in on the test node first. Have two small pictures with different file names at hand.

1. The app publishes with no refusal.
2. The page opens with no console error.
3. The app loads `/v1/libs/aimeat-storage.js` from this node.
4. With no pictures, the gallery is empty and `empty` says so.
5. Choose a picture in `file-input`: it uploads with no further press, `upload-status` says it is done, and the picture shows in `gallery` with no reload.
6. Choose the second picture: both show. The first one is not replaced.
7. Reload: both pictures are still in the gallery and both load (no broken picture icon).
8. Open the file's own address on the node (`/v1/pub/<account>/<key>`) in a private window with nobody signed in: the node refuses it. The pictures are private.
9. On the node, each picture is a file of the account with visibility `private`, and no memory record holds picture data as text.
