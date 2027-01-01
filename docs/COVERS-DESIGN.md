# Illustrated covers

A newsletter can give each issue a briefing writes an illustrated cover in place of its plain share card: a paper collage (one black
and white cut-out photograph, one object in color, a sheet of colored paper) with a two or three line headline on torn strips. Off by
default: `brand.covers`, on the newsletter's settings page, in the API and in the MCP tools.

The cover is the issue's share card. It has the card's address (`/archive/{slug}/og?p={issue}&v={hash}`), so the email, the website's
issue list, the issue's page and its link previews all show it with no code of their own, and the RSS feed names it as the issue's
`media:content`.

## How one is made

1. **The idea** (`lib/briefings/cover.js`). At the start of the `deliver` stage the briefing's own `write` model is asked once for
   `{ subject, spot, kicker, lines }`, from the issue's title and first three stories. The code picks the paper, a new color each day.
   The step is named `cover` in the run's calls, is paid with the owner's key like any other step, and its answer is saved in
   `work.cover` before delivery, so a repeated delivery has the same idea.
2. **The picture** (`lib/cover-art.js`). Delivery draws it with Workers AI (`COVER_IMAGE_MODEL`, about 5 seconds) after it makes the
   draft and before the test email. It counts as one of the account's daily AI requests, which is given back when the drawing fails. The
   call goes to the model without AI Gateway, which refuses the multipart stream this model takes. The JPEG is kept in the IMAGES bucket
   at `covers/{newsletterId}/{campaignId}.jpg`, and the draft's `cover` names it with the words.
3. **The card** (`drawIssueCover` in `lib/card-images.jsx`). The card route sets the headline, the kicker, the newsletter's name and the
   date over the picture. The image model never draws words. A cover is a photograph, 1.4 MB as a PNG, so the route makes it a JPEG of
   about 150 KB through the Images binding (`IMAGE_TRANSFORM`); without the binding it serves the PNG.

## What can go wrong

An issue never fails for its cover. A rate limit on the idea (the writer has often just used the minute's tokens) holds the issue for the
next tick, three times at most. Otherwise it doesn't wait: when the idea doesn't fit the limits twice, the model refuses, the picture takes over 45
seconds, the day's AI requests are used up, or the server has no R2 bucket or Workers AI (most self-hosted servers), the issue has its
plain card. The owner's email or the run's notes say so. When the route can't read or draw a cover it serves the plain card, then the
newsletter's.

An owner who doesn't like a picture picks "Plain card" on the campaign's send step, or `showCover: false` on `update_campaign`. The card's
address changes with it, so no reader sees the old one from a cache.

## Rules for the picture

In the prompt: no real or named people, logos, products, flags, maps, words or numbers; no joke when the story is about deaths, injuries,
abuse or people losing their homes; every figure in the headline comes from the story. `readCover` checks the lengths, and
`coverArtPrompt` adds the style.
