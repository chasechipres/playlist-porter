# The Claude page

A page that runs inside Claude (an artifact): load playlists, ask Claude to rework them, preview the result, and open it in playlist-porter. It uses the site's own modules in `docs/js/`, so both read files and check answers the same way.

- `index.html`, `page.js`: the page.
- `ask.js`: one request for a library of up to 1,200 tracks; above that, a plan from a sample of 300 tracks, then batches of 500.

## Publishing it

Publish these files as one artifact, keeping their paths, except that `claude-page/index.html` goes to the top as `index.html`:

```
index.html                 from claude-page/index.html
claude-page/page.js
claude-page/ask.js
docs/js/ai.js  csv.js  files.js  flow.js  names.js  viz.js  zip.js
docs/sample/Rainy_Sunday.csv  Sunset_Drive.csv
```

It declares two capabilities: `sample` (ask Claude, on the account of whoever has the page open) and `downloads` (**Save CSV**). Where either isn't available the page hides it or says so. Publish again after changing any of these files: `library` codes and rules have to match the site's.

## Linking it from the site

Set `CLAUDE_PAGE` in `docs/js/app.js` to the page's address. **Open Claude** in step 2 then goes there, and the page reads the same copied text. Do this only when both are true:

1. The page is shared with anyone who has the link.
2. Someone other than its owner, signed in to their own Claude account, has asked it something and got an answer. Claude's [help page on sharing](https://support.claude.com/en/articles/9547008-share-artifacts) says this doesn't work today, while its [page on artifacts](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them) says each person's use counts toward their own plan. Try it before relying on either.

Visitors with only the link can't use **Save CSV**, which is why the way back is a link and not a file.
