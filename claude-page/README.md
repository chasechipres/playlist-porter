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

## How the site links to it

**Open the Claude page** in step 2 goes to `CLAUDE_PAGE` in `docs/js/app.js`, and the page reads the text the site copied. The page has to be shared with anyone who has the link, or that button fails for visitors.

Sharing it doesn't prove that its Claude part runs for them. Claude's help pages disagree: the [one on artifacts](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them) says each person's use counts toward their own plan, the [one on sharing](https://support.claude.com/en/articles/9547008-share-artifacts) says the parts that use Claude don't work outside the owner's account. So nothing depends on it:

- The site offers an ordinary Claude chat beside the page, with the same copied text.
- The page opens with a finished example and works while it waits for Claude, which can take over a minute. After 8 seconds, or when Claude turns out not to be available or allowed, it offers the chat too: copy, paste there, paste the answer back.

Visitors with only the link can't use **Save CSV**, so the button is hidden for them. The way back is a link for that reason, not a file.
