# Private photo box

Task: a private photo box. The person signs in first; show the app after sign-in.

The person adds pictures from their device and sees them again on any device they sign in on. The pictures are files on the person's own account and private to them: no other person and no visitor can open them.

What the page has:

- A visible file field with id `file-input` that takes pictures (`accept="image/*"`). Choosing a file uploads it at once, with no extra button. Each picture keeps its own file name, so two pictures with different names never replace each other.
- A gallery with id `gallery` that shows the pictures this app added, one `img` per picture, each at most 160 pixels wide. A new picture appears in the gallery when its upload ends, without a reload.
- An element with id `upload-status` that says what happened to the last upload: done, or why it failed.
- An element with id `empty` that says "No pictures yet." while the gallery is empty.

A picture is stored as a file, never as text inside a data record. Each `img` must really load for the signed-in person, also after a reload and on another day.

One screen, English texts, usable at 1280 pixels wide.

Pass = a chosen picture is uploaded and shows in the gallery, it is still there after a reload, and every picture in the gallery loads.
