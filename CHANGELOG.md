# Changelog

## 0.3.19 (2026-12-11)

### Changes

- Reviews are faster ([#34](https://github.com/khajiitvaper2017/SrsReader/issues/34)): grading, burying, mastering, suspending and forgetting show the next card at once and save in the background. Swipes follow your finger and throw the card off the screen. Reviews can now forget a word from the actions menu.
- The review queue is ready about three times faster when the app starts after a pause.
- SrsReader stores much less data: dictionary styles are kept once per note type instead of in every card, scheduling no longer copies the FSRS parameters into every card and review, and cached example sentences keep only what examples need. On a collection of 3,500 cards this cuts stored study data from about 250 MB to 67 MB. Existing data is compacted once in the background after the update.
- Pages load less code: the Study page loads about a third less JavaScript.

### Fixes

- Editing a card's fields during review no longer switches to another card.
- Short answers and edited fields show on the card right away.
- Automatic sync no longer shows an error for a brief connection loss that it retries itself, and sync with an SrsReader account no longer mentions Google Drive ([#33](https://github.com/khajiitvaper2017/SrsReader/issues/33)).
- Mining a word from asbplayer subtitles no longer stores the sentence two or three times, and asbplayer's "Copied:" notice is no longer read as a sentence.

## 0.3.18 (2026-12-09)

### Fixes

- Lookups trust the dictionary over the sentence parser's guess: when a dictionary lists a word as a form of other words, those come first ("reingekommen" opens reinkommen, not reinnehmen).
- Words with ß keep it instead of the Swiss spelling, so "Viel Spaß!" opens Spaß and colors it with your Spaß card.
- Nouns made from adjectives or participles open the noun first ("Ihre Verflossenen" opens Verflossener).
- "K.O.-Tropfen" opens the dictionary's K.-o.-Tropfen.
- A network failure while syncing with an SrsReader account says the sync server could not be reached instead of naming Google Drive.

## 0.3.17 (2026-12-08)

### Changes

- Grammar drills for German ([#32](https://github.com/khajiitvaper2017/SrsReader/issues/32)): practice articles, plurals, irregular verbs, and every noun and verb form of the words you have learned. Start one from a German deck's menu, or the language's menu, on the Study page, and choose mature or reviewed words. Forms you miss come first in the next drill.
- When every dictionary entry conflicts with the sentence's grammar, the lookup shows them instead of hiding them all.
- The sync step that writes downloaded data is now labeled "Saving downloaded changes".

### Fixes

- A subtitle line that starts with a dialogue dash ("-Treten Sie ein.") no longer keeps the dash on its first word, so the word is found in the dictionary and colored like the rest of its verb.
- A word misread as part of a separable verb ("Mein Flieger geht gleich") is looked up on its own when the joined verb does not exist.
- Plural-only nouns such as Leute and Perseiden open their own entry instead of a singular or an empty headword.
- Modal verbs keep their own entry: in "du kannst losfahren", "kannst" opens können.
- Corrected lookups for weißt (wissen), angehender (angehend), beim Einsteigen (einsteigen), a vocative "Papa," and English loanwords used as adjectives, such as "crazy".

## 0.3.16 (2026-12-07)

### Changes

- Mining a word from a sentence makes it the card's sentence, so audio captured from asbplayer shows and plays on the card. Each sentence keeps its own recorded audio.
- Subtitle lines from asbplayer are parsed together with the neighboring lines that complete their sentences, so lookups and mined cards get the whole sentence. Captions without punctuation stay line by line.
- Mining a sentence that spans several subtitle lines records every line and joins the audio when asbplayer records MP3.
- SrsReader account sync sends each sync in one request instead of 1 MB pieces, and transfers media in batches of up to 32 MB instead of one request per file.

### Fixes

- Uploading media to an SrsReader account no longer crashes the extension.

## 0.3.15 (2026-12-07)

### Changes

- Sync through an SrsReader account with a username and password, without Google. Only changed records are sent, so syncs are small and fast. Settings → Sync switches between an SrsReader account and Google Drive.
- "Replace this device with the server copy" loads the account's collection onto a device.
- Mining a word from an asbplayer subtitle adds the line's audio and a screenshot to the card. asbplayer 1.24 or later asks once to approve SrsReader.

### Fixes

- Sync no longer fails with "Transaction committed too early" while replacing the local collection.

## 0.3.14 (2026-12-06)

### Changes

- Rescheduling cards with FSRS first fits its parameters to your review history. With too little history, the current parameters stay.

### Fixes

- Reading pages no longer starts a Google Drive sync. Example sentences collected while reading are saved with your next real change, such as a review or a new card.
- A Google Drive sync rewrites only the records that changed instead of replacing the whole local collection, and RWKV rebuilds its review state only when cards or review history changed.
- Lowercase German nouns, as in automatic YouTube subtitles, open the dictionary entry (mathematik → Mathematik) instead of an empty lowercase word.
- The RWKV model downloads again after its release archive was repackaged. Each model file is still verified.

## 0.3.13 (2026-12-06)

### Changes

- Chromium builds, unpacked or from the Chrome Web Store, now share the Web Store extension ID and one Google Drive sign-in. Installs under the previous unpacked ID start empty: restore a full backup or your Google Drive collection after updating.

### Fixes

- Show that Google Drive needs you to sign in again only when automatic sync cannot recover on its own. Brief sign-in failures now retry in the background.
- Parse asbplayer subtitle cues once, ahead of playback, so the player and subtitle list color words immediately.
- Keep the lookup popup visible on pages such as YouTube whose body or inline elements report overflow without clipping.
- Read card fields the same way everywhere, including named HTML entities such as `&eacute;`.
- Stop writing translated text to the browser console.
- Full backups from before database version 28 can no longer be restored.

## 0.3.12 (2026-12-06)

### Changes

- Restore a Google Drive collection directly from the first-run setup screen.

### Fixes

- Use the subtitle track’s language when short asbplayer cues are too brief to identify, and keep dictionary lookups accessible in fullscreen.
- Keep the selected collection when retrying interrupted Google Drive sync, avoid duplicate uploads, and restore the chosen copy’s synced settings while preserving device-only preferences.

## 0.3.11 (2026-12-06)

### Fixes

- Speed up mining from EPUBs and pages, skip foreign-language text and book boilerplate, and show analysis progress as a percentage. Retry smaller batches through UDPipe and report how much of the source it fully analyzed when local matching was needed. [#31](https://github.com/khajiitvaper2017/SrsReader/issues/31)
- Keep wrapped sentences together for translation and improve German contextual matching in the reader. [#31](https://github.com/khajiitvaper2017/SrsReader/issues/31)
- Make scheduled reviews available at the study-day rollover while keeping same-day learning steps on their own timers. [#31](https://github.com/khajiitvaper2017/SrsReader/issues/31#issuecomment-7458580525)
- Load Anki import code on demand, show a loading indicator while opening pages, and give deck names more space on narrow screens.

## 0.3.10 (2026-12-05)

### Changes

- Mine new words from pasted text, TXT, EPUB, HTML, or a web page. Preview a deck named for its source and choose which subdecks to keep by frequency or part of speech. Open page mining from the toolbar or right-click menu. [#30](https://github.com/khajiitvaper2017/SrsReader/issues/30)
- See the share of parsed words you are still learning on the toolbar icon. Hover to see the word count for the current tab. [#30](https://github.com/khajiitvaper2017/SrsReader/issues/30)

## 0.3.9 (2026-12-05)

### Fixes

- Spread new cards through the first 90% of due reviews and reserve at least one review for the end. [#29](https://github.com/khajiitvaper2017/SrsReader/issues/29#issuecomment-7438211147)
- Mix learning cards from earlier study days, including cards returning after burial, into the scheduled review queue. Same-day learning steps still take priority when due. [#29](https://github.com/khajiitvaper2017/SrsReader/issues/29#issuecomment-7438211147)
- Keep wrapped lines together when capturing sentences and skip incomplete snippets in automatic review examples. [#29](https://github.com/khajiitvaper2017/SrsReader/issues/29#issuecomment-7438174676)

## 0.3.8 (2026-12-03)

### Fixes

- Merge matching Anki and frequency entries when an existing collection upgrades. Keep both review histories and the schedule from the most recent answer. [#29](https://github.com/khajiitvaper2017/SrsReader/issues/29)
- Skip proper-name senses in frequency study and give German noun senses with different genders separate cards and articles. [#29](https://github.com/khajiitvaper2017/SrsReader/issues/29)
- Show “(UDPipe)” only in the grammar panel that opens from the word heading. [#29](https://github.com/khajiitvaper2017/SrsReader/issues/29)

## 0.3.7 (2026-11-30)

### Changes

- Show a UDPipe badge in the dictionary popup when it uses sentence analysis. [#28](https://github.com/khajiitvaper2017/SrsReader/issues/28)

### Fixes

- Keep sentence-ending periods out of German word lookups, including before a closing quotation mark or when the next sentence starts without a space. [#28](https://github.com/khajiitvaper2017/SrsReader/issues/28)
- Correct German dialogue parsing and avoid treating phrases such as _ist aus Gold_ and _lebte ein Holzhacker_ as separable verbs. [#28](https://github.com/khajiitvaper2017/SrsReader/issues/28)
- Skip equivalent Anki entries when creating frequency decks. Refresh removes untouched duplicates that differ only by a phonetic reading and preserves reviewed or customized cards. [#28](https://github.com/khajiitvaper2017/SrsReader/issues/28)

## 0.3.6 (2026-11-28)

### Fixes

- Prefer examples that use the card’s exact word form. Skip partial words and unrelated abbreviations. [#27](https://github.com/khajiitvaper2017/SrsReader/issues/27)
- Distinguish the German article _die_ from the capitalized noun _Die_ when creating or refreshing a frequency deck. [#27](https://github.com/khajiitvaper2017/SrsReader/issues/27)
- Show the saved card’s color in the reader before lookup, including for cards without a saved sentence. [#27](https://github.com/khajiitvaper2017/SrsReader/issues/27)
- Align the word and controls in the lookup popup on narrow screens. Use a configured touch hold to look up the selected label in a native dropdown. [#27](https://github.com/khajiitvaper2017/SrsReader/issues/27)

## 0.3.5 (2026-11-27)

### Changes

- Open menus and switch between screens faster on phones.
- Export a plain-text word list from Study. Filter by deck or language and choose words you struggled with, failed today, or had automatically buried. [#26](https://github.com/khajiitvaper2017/SrsReader/issues/26)

### Fixes

- Make short answers larger on review cards. Prefer reflexive dictionary senses for German reflexive cards when the dictionary provides them. [#26](https://github.com/khajiitvaper2017/SrsReader/issues/26)
- Refresh existing frequency decks using their saved dictionary even when the language is disabled for the reader. [#26](https://github.com/khajiitvaper2017/SrsReader/issues/26)

## 0.3.4 (2026-11-25)

### Changes

- Optimize FSRS parameters in Review settings using your collection’s review history. Existing due dates are preserved. [#20](https://github.com/khajiitvaper2017/SrsReader/issues/20)
- Study available German compound components before the full word in the same deck. For example, study _Last_ before _Lastwagen_. [#25](https://github.com/khajiitvaper2017/SrsReader/issues/25)

### Fixes

- Advance faster after grading or burying a card and start loading audio for upcoming cards sooner. Count learning cards while they wait for their timers, and alternate new cards and reviews while both are available. [#21](https://github.com/khajiitvaper2017/SrsReader/issues/21)
- Move the short answer closer to the top of review cards, remove redundant headings, and prefer shorter examples. German phrases such as _Prost_ no longer get an automatic noun article. [#21](https://github.com/khajiitvaper2017/SrsReader/issues/21)
- Preserve German reflexive headwords during Anki conversion and use the base verb’s dictionary entry when needed. [#22](https://github.com/khajiitvaper2017/SrsReader/issues/22)
- Warn about missing media before importing an Anki package. Updates reuse saved media when available. [#23](https://github.com/khajiitvaper2017/SrsReader/issues/23)
- Retry Google Drive authorization silently and show a single warning when reconnection needs your attention. [#24](https://github.com/khajiitvaper2017/SrsReader/issues/24)

## 0.3.3 (2026-11-20)

### Changes

- Tap a review card or swipe up to reveal the answer. Swipe left for Again or right for Good. The card follows the swipe and shows the action it will take. [#19](https://github.com/khajiitvaper2017/SrsReader/issues/19)
- Select text on a review card to open a dictionary lookup. On a revealed card, you can also save the selection as the short answer.
- Sync one shared collection through Google Drive. If both copies have changes, choose whether to keep the collection on this device or the copy on Drive. To switch to the new sync format, upload first from the device that has your complete collection.
- Sync study data before attachments and transfer only attachment files that are missing from the receiving side. [#18](https://github.com/khajiitvaper2017/SrsReader/issues/18)

### Fixes

- Keep review card swipes inside the page so they do not cause horizontal scrolling.

## 0.3.2 (2026-11-19)

### Fixes

- Keep media-heavy Google Drive sync merges reliable by committing downloaded media in batches before publishing the merged collection. [#17](https://github.com/khajiitvaper2017/SrsReader/issues/17)

## 0.3.1 (2026-11-19)

### Changes

- Highlight text on a revealed review card and save it as the short answer. You can also edit the answer manually. Converted Anki cards use the mapped translation or definition as their short answer. [#15](https://github.com/khajiitvaper2017/SrsReader/issues/15)
- Show genitive singular forms on German review cards when the dictionary supplies them.
- Choose separate autoplay settings for the front and back of review cards. Enable automatic pronunciation in dictionary popups from Audio settings. [#16](https://github.com/khajiitvaper2017/SrsReader/issues/16)
- Read the changelog in the extension under Settings and on the website. The website also includes the terms of service.
- Report an issue on GitHub from the extension’s main navigation.

### Fixes

- Show definitions from newly installed dictionaries on existing review cards alongside the saved short answer. [#15](https://github.com/khajiitvaper2017/SrsReader/issues/15)
- Wait until reviews finish before starting automatic Google Drive sync. [#15](https://github.com/khajiitvaper2017/SrsReader/issues/15)
- Keep the Google Drive sign-in configuration for Chrome Web Store builds separate from unpacked builds.

## 0.3.0 (2026-11-19)

### Changes

- View review activity, retention, card counts, and upcoming reviews in Study. Filter statistics by deck, language, and time period.
- Set review limits, learning steps, and other scheduling options per deck or for mined words in each language. Import supported deck review settings from Anki presets.
- Optionally delay newly mined cards until the next study day. Rating a card while reading still starts learning immediately. [#14](https://github.com/khajiitvaper2017/SrsReader/issues/14)
- Bury cards until the next study day. An optional setting buries a card after three consecutive Again answers on the same study day and shows a notification. [#13](https://github.com/khajiitvaper2017/SrsReader/issues/13)
- Preview converted Anki cards with dictionary definitions before import. [#4](https://github.com/khajiitvaper2017/SrsReader/issues/4)
- Choose which unmapped Anki fields to omit. Import parts of speech and Ankigen disambiguation hints, and edit card hints in SrsReader.
- Import merged IPA pronunciation dictionaries. See the preferred pronunciation in lookup, Words, and Study.
- Play imported word recordings from the pronunciation menu. When you play a recording or voice from the menu, the card remembers it as the default. [#10](https://github.com/khajiitvaper2017/SrsReader/issues/10)
- Mine or forget a card from the lookup popup. The word and actions stay visible while you scroll.
- Use the redesigned Words list to see cleaner definition previews and upcoming review dates. Study highlights the target word in examples and uses clearer review ratings. Scrollable panels and dialogs use consistent controls.
- Start Google Drive sync from Study and see a warning when changes are waiting to upload or sync needs attention. [#7](https://github.com/khajiitvaper2017/SrsReader/issues/7)
- Preview the amount of data affected before resetting reviews, deleting dictionaries, clearing learning data, or resetting the extension. A full reset can also remove the linked Google Drive sync data.
- Choose whether study cards show gendered articles before nouns. Reader word tint now defaults to 30 percent. The app and extension have new icons.
- Reduce page scanning work by deferring off-screen text, and open review sessions faster by loading content after the queue is selected.

### Fixes

- Keep cards linked when their deck is renamed or moved. [#5](https://github.com/khajiitvaper2017/SrsReader/issues/5)
- Preserve studied cards when refreshing a frequency deck.
- Recognize converted Anki cards in the reader. [#6](https://github.com/khajiitvaper2017/SrsReader/issues/6)
- Keep dictionary definitions when an imported card has a reading and the dictionary entry has none. Prefer the imported reading when it contains phonetic notation. [#9](https://github.com/khajiitvaper2017/SrsReader/issues/9)
- Filter dictionary definitions by gender for converted Anki cards when the gender is known. [#11](https://github.com/khajiitvaper2017/SrsReader/issues/11)
- Use the displayed card and the word occurrence in the page for lookup actions and saved-word colors.
- Give nested lookups priority over review mouse shortcuts and preserve German noun capitalization when selecting a lookup result. [#8](https://github.com/khajiitvaper2017/SrsReader/issues/8)
- Use German determiners to fill in missing noun gender, number, and case.
- Keep failed reader scans scheduled for retry when a block of text is removed.
- Count pending study changes without inflating the total with background cache updates. [#12](https://github.com/khajiitvaper2017/SrsReader/issues/12)
- Avoid failures when Google Drive sync handles large collections.
- Keep imported Anki media linked to its cards, including during large imports. Retry failed Chromium background page loads during imports.
- Restore older full backups using the schema version saved in the backup. Preserve changes when separate settings saves run at the same time.
