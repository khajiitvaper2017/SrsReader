# Changelog

## 0.4.11 (2026-12-27)

### Fixes

- German lookups and review cards now show overlapping adjective, adverb and determiner meanings. For example, _scheinbar_ shows both “apparent” and “apparently”. Determiner and pronoun meanings also appear together.
- Opening the browser’s text selection menu during review no longer hides the app menu. You can extend the selection to a phrase and choose “Use as short answer”.

## 0.4.10 (2026-12-25)

### Changes

- Sync no longer runs during FSRS optimization, rescheduling, scheduler changes or RWKV preparation. Automatic sync tries again later. A sync you start yourself waits for the work to finish.

### Fixes

- Mining an analyzed file no longer adds a second copy of a word that is already saved with IPA, such as _für_ and _für_ /fyːɐ̯/. Existing duplicates are merged with their studied cards and review history. If either copy was mastered, the merged word is mastered.
- Refreshing a frequency deck no longer fails with "Transaction committed too early".

## 0.4.9 (2026-12-24)

### Fixes

- Moving the pointer between letters of the same word no longer restarts the hover delay. The scanner also starts loading the popup while it resolves the first lookup.
- Review cards show the full background at the top on both sides, without a divider across the picture. Muted WebM loops start on the question and keep playing when pronunciation audio stops.
- Right-clicking selected review text opens the browser menu for copying, web search and other actions. Selecting text still shows dictionary lookup and short-answer actions.
- German subtitle mining distinguishes _Mir gefällt das_ (_gefallen_) from _Er hat einen Baum gefällt_ (_fällen_). It also links _gestorben_ to _sterben_, recognizes commands like _Pass auf dich auf_ and labels _wollen_ as a verb.
- German dialogue handles ellipses, questions and abbreviated titles more accurately.

## 0.4.8 (2026-12-22)

### Changes

- The Study page loads German deck counts faster by checking compound words in batches. Reviews look up only the vocabulary needed to rank example sentences.
- German Tatoeba downloads now include a ready-to-use index of 251,972 sentences. If you already have German examples installed, download them again to use the new index.

### Fixes

- Grading or burying a card no longer triggers duplicate queue refreshes. Changes to several compound parts during a queue load now share one follow-up refresh.
- German examples now match the dictionary headword and part of speech in the new index. For example, _einen langen Roman_ illustrates _lang_ and no longer appears under the verb _langen_.
- German subtitle parsing recognizes more separable verbs, including _reinkommen_ in _Kommst du mit rein?_.

## 0.4.7 (2026-12-21)

### Fixes

- German lookups and mined cards now use the sentence to distinguish capitalized words from names and nouns. For example, _Sind sie zu spät?_ opens _sein_, _Alles, was Sie brauchen!_ opens _alles_, and _Gut gemacht!_ opens _gut_. In _das Gut_, the noun stays a noun.
- When you mine a subtitle file with one cue per line, a line without final punctuation can now end a sentence. This keeps the next speaker’s words out of the previous example.

## 0.4.6 (2026-12-17)

### Changes

- With asbplayer, SrsReader parses the whole subtitle file at once and uses the result for both the subtitle line and the side panel. Before, each was parsed separately while you watched.
- SrsReader no longer checks for old data to convert every time it starts.

### Fixes

- Cards show their definitions again when the sentence uses a word differently than the dictionary lists it. For example, the card for _her_ in "wer hinter dir her ist" was empty, because the dictionaries have _her_ only as an adverb.
- Other forms of a saved word now have the color of its card. Before, _den Flug_ or _Flüge_ could look new although you had saved _der Flug_. The same goes for the parts of compounds, such as _Flug_ in _Abschiebeflug_. Nouns with another gender stay separate words.
- Many German words open the right entry, checked on the subtitles of six TV episodes. For example:
  - Verbs: _hingerichtet_ is _hinrichten_ (not _einrichten_), _Reiß dich zusammen_ is _zusammenreißen_ and _schwillt an_ is _anschwellen_.
  - Nouns: _eine Falle_ is a trap (not _der Fall_) and _Romane_ are novels.
  - Phrases: _am nächsten Tag_ and _unter anderem Namen_ are no longer taken for the fixed phrases _am nächsten_ and _unter anderem_.
  - Short words such as _ihn_, _Na_ and _Danke_ at the start or end of a line, and words next to dots, quotes or other marks.
- More compounds are split: _Hauptkommissar_ opens _haupt-_ and _Kommissar_, _weggeweht_ opens _weg-_ and _wehen_. The plates in _Terrassenplatten_ are no longer a flat tire.

## 0.4.5 (2026-12-16)

### Changes

- Select several words on the Words page and change them together. Move them to another deck, bury them until tomorrow, suspend, resume, master or delete them. "Select all" takes every word that matches the search and filters. When you view one deck, moving, burying, suspending and deleting leave the word's cards in other decks alone.
- Mining a book now saves up to ten example sentences for each word instead of one. It prefers sentences with few other unknown words, then short ones. Words that occur once still have one sentence.
- Analyzed books are kept on your device. Open one again under "Mine words" to mine more words, such as rarer ones, without waiting for another analysis. You can add the words to the same deck.
- "Update sentences on saved cards" gives words you already mined from a book the new sentences. Review progress does not change.
- "Delete new words" in a deck's menu deletes only cards you have never reviewed.
- RWKV comes in two sizes from the November 28 release: Small and Tiny. Tiny prepares your reviews about twice as fast and is slightly less accurate. Choose one under Settings > Review > Algorithm.
- If you use RWKV, SrsReader switches to the new Small model. It downloads it once (9 MB), rebuilds its state from your review history and reschedules your cards. Update all your devices: version 0.4.4 cannot load a collection with reviews made by the new models. It shows a sync error and keeps its own data.

### Fixes

- Review shortcuts work only during reviews. Before, pressing your lookup key again could grade the word in the popup as Good by accident.
- German words inside English definitions, such as _gemütlich_ in "cosy, gemütlich", open their German entry. Before, the popup looked them up as English.
- The "Previous word" button in the popup works again after you open a word that has no dictionary entry.
- A mined _der Mensch_ card no longer shows the rare _das Mensch_, which is a different word. The same goes for other nouns with a gender that dictionaries mark as regional, rare or dated. Other dialect meanings stay.

## 0.4.4 (2026-12-15)

### Changes

- German verbs with a strong and a weak form that mean different things now have separate cards, like nouns with several genders. For example, _bewegen_ (_bewegte_, to move) and _bewegen_ (_bewog_, to persuade) no longer share one card. Each card shows only its own meanings and forms.
- Cards you already have are split too. Your card keeps its review history, and the other verb is added as a new card. A card mined from a sentence keeps only the verb used there.
- From this version on, sync asks before it loads data saved by a newer version of SrsReader. You can cancel and update first, load it anyway, or upload this device's data instead.

### Fixes

- The deck list no longer counts a new card that you cannot study yet. This happened when part of a German compound was mined the same day.
- Optimizing FSRS, rescheduling cards and preparing RWKV show their progress in the same alert as other tasks, on every page. Mining a book uses it too.
- Deck dialogs close as soon as you confirm, so they no longer cover the progress.

## 0.4.3 (2026-12-15)

### Fixes

- Mining a German book no longer makes separate cards for forms of the same word:
  - _einer_, _einem_ and _einen_ share the card _ein_. The same goes for _jeden_ (_jeder_), _dem_ (_der_), _mir_ (_ich_) and similar words.
  - _acht Tage_ gives the card _der Tag_, not the informal _Tage_ for a period. Plurals such as _Hüte_ give _der Hut_. _Leute_ and _Eltern_ keep their own cards.
  - Past tense verbs give the verb you would look up: _suchte_ is _suchen_, _rief_ is _rufen_, _schliefen_ is _schlafen_ and _gelang_ is _gelingen_.
  - Old spellings use the current word, so _mußte_ is _müssen_ and _Schloß_ is _Schloss_.
- The reader and its popup use the same base words. German phrases such as _die anderen_ now also show the same word in both.

Cards you already mined stay as they are. To replace them, delete the mined deck and mine the book again. This also deletes that deck's review progress.

## 0.4.2 (2026-12-13)

### Changes

- German shorthand lists that share the start of a word are understood. In _Geldtheorie und -politik_, the reader shows _-politik_ as part of _Geldpolitik_.

### Fixes

- Study no longer says "No reviews due" while the deck list shows new cards waiting. A German compound held back until you learn its parts now gives its place to another new card. Learning and relearning cards can be reviewed early again when nothing else is ready, and the deck list counts only cards you can actually study.
- A word's color in the reader always matches the word its popup shows. Before, _Nein_ could be colored as an unknown, obsolete verb while the popup showed the _nein_ you had mastered.
- German verb cards list each form once, for example _erhält_ instead of _erhält / er/sie/es erhält_.
- German reading fixes:
  - _die Musik._ at the end of a sentence is the noun, not an abbreviation of _musikalisch_.
  - Present participles such as _reichend_ link to their verb, and _ihr_ in _könnt ihr_ is no longer read as _sie_.
  - In _habe ich das Geld beisammen_, _habe_ is no longer linked to a later verb.
  - _nicht sehen zu müssen_ is no longer read as _zusehen_, and _empfunden zu haben_ is no longer the idiom _zu haben_.
  - Footnote numbers attached to a word, as in _etabliert.1_, no longer hide the word.

## 0.4.1 (2026-12-12)

### Fixes

- The German reader now recognizes a saved verb across separated and infinitive forms. A card saved from _passen … auf_ keeps its review status when you read _aufpassen_.
- German headings in all caps now use dictionary entries such as _Verwandlung_ instead of guessed compounds like _VERWANDLung_.

## 0.4.0 (2026-12-12)

### Changes

- The German reader now uses nearby words and your installed dictionaries to recognize inflections, separable verbs and noun senses offline. For example, it distinguishes _sie verkauften Bücher_ from _die verkauften Bücher_. UDPipe remains optional, and previously analyzed sentences are available offline.
- German lookups and cards show compound parts when the dictionary identifies them. Study introduces unfamiliar parts before the compound and keeps them on separate days. [#35](https://github.com/khajiitvaper2017/SrsReader/issues/35)
- **Mine from Book** analyzes books and saves decks faster. Dictionary imports and page scanning are also faster.
- Reviews can play a noun’s plural after the word when the dictionary provides it. This is on by default for German and Arabic. Sentence audio now sits beside word audio. [#35](https://github.com/khajiitvaper2017/SrsReader/issues/35)

### Fixes

- Using **Undo** immediately after grading brings back the card you just answered. Selecting a short answer no longer picks up dictionary labels. [#35](https://github.com/khajiitvaper2017/SrsReader/issues/35)
- German lookups keep the preposition _in_ at the start of a sentence and recognize _Jahre_ as a form of _Jahr_. Phrases such as _die Suche nach_ no longer trigger unrelated verbs.
- Cards keep their dictionary formatting when definitions refresh. Book mining checks for words saved in another tab before adding cards.
- Fixed a sync failure when downloading large numbers of small media files.

## 0.3.19 (2026-12-11)

### Changes

- Grading, burying, suspending, or marking a word as mastered now shows the next prepared card immediately. SrsReader saves your changes in the background. You can also choose **Forget** from the review menu. [#34](https://github.com/khajiitvaper2017/SrsReader/issues/34)
- When you swipe to grade, the card follows your finger and slides off the screen.
- Reviews start faster after a break. In one test, preparing the queue took about half a second, down from 1.5 seconds.
- Collections take up less space. SrsReader now stores dictionary styles once per note type, shares scheduling settings across cards, and keeps fewer details for cached examples. The update reduced one 3,500-card collection from 250 MB to 67 MB.
- SrsReader compacts existing collections in the background.
- The Study page also loads about a third less JavaScript.

### Fixes

- Editing a field keeps the current card on screen. Short answers and other edits appear immediately.
- Automatic sync retries brief connection failures without showing an error. Messages for SrsReader accounts now refer to the correct service. [#33](https://github.com/khajiitvaper2017/SrsReader/issues/33)
- Line breaks in asbplayer subtitles no longer create duplicate examples. SrsReader also ignores the “Copied” notification.

## 0.3.18 (2026-12-09)

### Fixes

- German lookups now prefer dictionary entries that match the word in the sentence. Looking up _reingekommen_ opens _reinkommen_.
- Words such as _Spaß_ keep their ß, so the reader can match them to saved cards and show the right color.
- German nouns formed from adjectives or participles appear first in lookups. For example, _Ihre Verflossenen_ opens _Verflossener_.
- Looking up _K.O.-Tropfen_ finds the dictionary spelling _K.-o.-Tropfen_.
- If an SrsReader account cannot reach the sync server, the error identifies the correct service.

## 0.3.17 (2026-12-08)

### Changes

- Practice German articles, plurals, irregular verbs, and other noun and verb forms. In **Study**, open the menu for a German deck or the whole language. Choose mature cards or all reviewed cards. Forms you miss come first next time. [#32](https://github.com/khajiitvaper2017/SrsReader/issues/32)
- If no dictionary entry matches the grammar of a sentence, the popup shows all the entries.
- Sync now displays “Saving downloaded changes” while it writes them to your device.

### Fixes

- The reader recognizes the first word after a dialogue dash in subtitles such as _-Treten Sie ein._
- In _Mein Flieger geht gleich_, the reader looks up _geht_ and _gleich_ separately. In _du kannst losfahren_, _kannst_ opens _können_.
- Plural-only nouns such as _Leute_ and _Perseiden_ now open their own entries.
- Corrected lookups for _weißt_ (_wissen_), _angehender_ (_angehend_), _beim Einsteigen_ (_einsteigen_), _Papa_ in direct address, and borrowed adjectives such as _crazy_.

## 0.3.16 (2026-12-07)

### Changes

- Mining a word again replaces the example on its card. The previous example keeps its recording.
- SrsReader combines neighboring asbplayer subtitles into complete sentences for lookups and mining. It keeps captions without punctuation separate.
- When asbplayer records MP3 audio, SrsReader joins the recordings for sentences that span multiple subtitle lines.
- SrsReader account sync now uploads data in chunks of up to 32 MB, streams downloads, and groups media files into batches.

### Fixes

- Fixed a crash when uploading media to an SrsReader account.

## 0.3.15 (2026-12-07)

### Changes

- You can now sync with an SrsReader account using a username and password. Choose an account or Google Drive in **Settings → Sync**. After the initial sync, SrsReader sends only changes to your account.
- Choose **Replace this device with the server copy** to restore your collection from your account.
- Mining from asbplayer subtitles adds audio and a screenshot to the card. With asbplayer 1.24 or later, you only need to grant permission once.

### Fixes

- Fixed a “Transaction committed too early” error when replacing a local collection during sync.

## 0.3.14 (2026-12-06)

### Changes

- When you reschedule with FSRS, SrsReader first optimizes the settings using your review history. If there are too few reviews, it keeps your current settings.

### Fixes

- Reading a page no longer triggers a Google Drive sync. New examples sync with your next review or other change.
- Google Drive sync now writes only changed records. RWKV rebuilds its predictions only when cards or review history change.
- The reader recognizes lowercase German nouns in automatic subtitles. For example, _mathematik_ opens _Mathematik_.
- Fixed RWKV downloads after the model archive changed. SrsReader verifies each file individually.

## 0.3.13 (2026-12-06)

### Before you update

- Unpacked Chromium builds now use the same extension ID and Google Drive sign-in as the Chrome Web Store version. If you used the previous unpacked build, the new installation starts empty. Restore your collection from a full backup or Google Drive.
- Full backups must use database version 28 or later.

### Fixes

- Automatic sync retries temporary Google sign-in failures before asking you to sign in again.
- Word colors appear sooner in asbplayer playback and the subtitle list.
- Fixed dictionary popups disappearing on YouTube and other sites.
- Card fields now display HTML characters such as `&eacute;` consistently.
- Translations no longer appear in the browser console.

## 0.3.12 (2026-12-06)

### Changes

- You can restore a Google Drive collection during initial setup.

### Fixes

- SrsReader uses the subtitle track’s language for short asbplayer lines and keeps lookups available in fullscreen.
- Retrying an interrupted Google Drive sync keeps your chosen collection and avoids duplicate uploads. Restoring a collection applies its synced settings and keeps preferences specific to this device.

## 0.3.11 (2026-12-06)

### Fixes

- Mining from EPUBs and web pages is faster. SrsReader skips boilerplate and text in other languages, shows progress as a percentage, and retries smaller sections when UDPipe struggles. You can see how much text UDPipe analyzed before local matching took over. [#31](https://github.com/khajiitvaper2017/SrsReader/issues/31)
- Wrapped sentences stay together for translation. German lookups use more of the surrounding sentence. [#31](https://github.com/khajiitvaper2017/SrsReader/issues/31)
- Scheduled reviews become available at the start of the study day. Same-day learning steps keep their own timers. [#31](https://github.com/khajiitvaper2017/SrsReader/issues/31#issuecomment-7458580525)
- Pages show a loading indicator, and deck names have more room on narrow screens. Anki import tools load only when you open them.

## 0.3.10 (2026-12-05)

### Changes

- Create a deck from pasted text, a TXT, EPUB, or HTML file, or a web page. Preview the deck and choose which subdecks to keep by frequency or part of speech. To mine a page, use the toolbar or right-click menu. [#30](https://github.com/khajiitvaper2017/SrsReader/issues/30)
- The toolbar icon shows what percentage of the words on a page you’re still learning. Hover over it to see the count for the current tab. [#30](https://github.com/khajiitvaper2017/SrsReader/issues/30)

## 0.3.9 (2026-12-05)

### Fixes

- New cards are spread across the first 90% of due reviews. When reviews are due, at least one stays at the end of the queue. [#29](https://github.com/khajiitvaper2017/SrsReader/issues/29#issuecomment-7438211147)
- Learning cards carried over from previous days, including buried cards, now appear among scheduled reviews. Same-day learning steps still come first when due. [#29](https://github.com/khajiitvaper2017/SrsReader/issues/29#issuecomment-7438211147)
- Wrapped lines stay together when you save a sentence. Automatic examples skip incomplete sentences. [#29](https://github.com/khajiitvaper2017/SrsReader/issues/29#issuecomment-7438174676)

## 0.3.8 (2026-12-03)

### Fixes

- The update merges duplicate Anki and frequency cards. It keeps both review histories and uses the schedule from the most recent answer. [#29](https://github.com/khajiitvaper2017/SrsReader/issues/29)
- Frequency decks skip proper names and give German nouns separate cards and articles when their meanings have different genders. [#29](https://github.com/khajiitvaper2017/SrsReader/issues/29)
- The UDPipe label now appears only in the grammar panel. Open it by selecting the word heading. [#29](https://github.com/khajiitvaper2017/SrsReader/issues/29)

## 0.3.7 (2026-11-30)

### Changes

- A UDPipe badge in the dictionary popup indicates when a lookup uses sentence analysis. [#28](https://github.com/khajiitvaper2017/SrsReader/issues/28)

### Fixes

- German lookups exclude the period at the end of a sentence, even before closing quotes or when the next sentence starts immediately. [#28](https://github.com/khajiitvaper2017/SrsReader/issues/28)
- Improved parsing of German dialogue. The reader no longer treats _ist aus Gold_ or _lebte ein Holzhacker_ as separable verbs. [#28](https://github.com/khajiitvaper2017/SrsReader/issues/28)
- Frequency decks skip words you already have in Anki. Refreshing a deck removes untouched duplicates that differ only in pronunciation and keeps cards you’ve reviewed or edited. [#28](https://github.com/khajiitvaper2017/SrsReader/issues/28)

## 0.3.6 (2026-11-28)

### Fixes

- Examples favor the exact form on the card and exclude partial matches and unrelated abbreviations. [#27](https://github.com/khajiitvaper2017/SrsReader/issues/27)
- German frequency decks distinguish the article _die_ from the noun _Die_. [#27](https://github.com/khajiitvaper2017/SrsReader/issues/27)
- Saved words show the correct color before you open a lookup, even on cards without a sentence. [#27](https://github.com/khajiitvaper2017/SrsReader/issues/27)
- Fixed misaligned controls in narrow popups. If you use touch and hold for lookups, you can now use it on the selected text in a dropdown. [#27](https://github.com/khajiitvaper2017/SrsReader/issues/27)

## 0.3.5 (2026-11-27)

### Changes

- Menus open faster and switching screens takes less time on phones.
- Export a plain-text word list from **Study**. Filter by deck or language, then choose difficult words, words you missed today, or cards SrsReader buried automatically. [#26](https://github.com/khajiitvaper2017/SrsReader/issues/26)

### Fixes

- Short answers are larger. German reflexive verbs show reflexive definitions first when available. [#26](https://github.com/khajiitvaper2017/SrsReader/issues/26)
- Frequency decks can refresh from their saved dictionary even when the reader has that language turned off. [#26](https://github.com/khajiitvaper2017/SrsReader/issues/26)

## 0.3.4 (2026-11-25)

### Changes

- You can optimize FSRS using your review history in **Review settings**. This keeps existing due dates. [#20](https://github.com/khajiitvaper2017/SrsReader/issues/20)
- When a German compound and its parts are in the same deck, you can study the parts first. For example, _Last_ comes before _Lastwagen_. [#25](https://github.com/khajiitvaper2017/SrsReader/issues/25)

### Fixes

- The next card appears sooner after grading or burying. Audio for upcoming cards starts loading earlier.
- Cards waiting for a learning step count toward the total. New cards and reviews alternate while both are available. [#21](https://github.com/khajiitvaper2017/SrsReader/issues/21)
- Short answers appear higher on the card. Examples are shorter, and German phrases such as _Prost_ no longer get an article. [#21](https://github.com/khajiitvaper2017/SrsReader/issues/21)
- Anki conversion keeps the _sich_ in German reflexive verbs and can find definitions under the base verb. [#22](https://github.com/khajiitvaper2017/SrsReader/issues/22)
- Anki imports warn about missing media before you start. Updating a deck reuses media you already have. [#23](https://github.com/khajiitvaper2017/SrsReader/issues/23)
- Google Drive retries sign-in silently and shows a single warning if you need to reconnect. [#24](https://github.com/khajiitvaper2017/SrsReader/issues/24)

## 0.3.3 (2026-11-20)

### Changes

- Tap a card or swipe up to reveal the answer. Swipe left for **Again** or right for **Good**. The card moves with your finger and shows the selected rating. [#19](https://github.com/khajiitvaper2017/SrsReader/issues/19)
- Select text on a card to look it up. After revealing the answer, you can also save the selection as the short answer.
- Google Drive now syncs one shared collection. **When switching to this format, upload from the device with your complete collection first.** If both copies have changed, choose which one to keep.
- Study data syncs before attachments. Only missing files need to transfer. [#18](https://github.com/khajiitvaper2017/SrsReader/issues/18)

### Fixes

- Swiping a review card no longer scrolls the page sideways.

## 0.3.2 (2026-11-19)

### Fixes

- Google Drive sync now saves downloaded media in batches to prevent failures when merging large collections. [#17](https://github.com/khajiitvaper2017/SrsReader/issues/17)

## 0.3.1 (2026-11-19)

### Changes

- Save a short answer by selecting text on a revealed card or typing it yourself. Converted Anki cards use the translation or definition you selected during import. [#15](https://github.com/khajiitvaper2017/SrsReader/issues/15)
- German cards show the genitive singular when the dictionary provides it.
- Choose whether to play audio automatically on the front, back, or both sides of a card. You can also turn on automatic pronunciation for lookups in **Audio settings**. [#16](https://github.com/khajiitvaper2017/SrsReader/issues/16)
- Read the changelog in **Settings** or on the website. The website also includes the terms of service.
- Report a GitHub issue from the main menu.

### Fixes

- Existing cards show definitions from newly installed dictionaries alongside your saved short answer. [#15](https://github.com/khajiitvaper2017/SrsReader/issues/15)
- Automatic Google Drive sync waits until your review session ends. [#15](https://github.com/khajiitvaper2017/SrsReader/issues/15)
- Chrome Web Store and unpacked builds now use separate Google Drive sign-in settings.

## 0.3.0 (2026-11-19)

### Study

- View activity, retention, card counts, and upcoming reviews in **Study**. Filter by deck, language, or time period.
- Set review limits, learning steps, and other options for each deck or for mined words in each language. You can also import supported settings from Anki presets.
- You can delay new cards until the next study day. Rating a word while reading still starts learning immediately. [#14](https://github.com/khajiitvaper2017/SrsReader/issues/14)
- Bury a card until the next study day. You can also have SrsReader bury it automatically and notify you after three consecutive **Again** ratings on the same day. [#13](https://github.com/khajiitvaper2017/SrsReader/issues/13)
- Examples highlight the word you’re studying. Review ratings are easier to read, and you can choose whether nouns show their articles.
- Review sessions open faster because SrsReader picks the next cards before loading their content.

### Cards and dictionaries

- Preview converted Anki cards with dictionary definitions before importing. [#4](https://github.com/khajiitvaper2017/SrsReader/issues/4)
- Choose which extra Anki fields to keep. Import parts of speech and Ankigen hints, then edit the hints in SrsReader.
- Import merged IPA dictionaries and see your preferred pronunciation in lookups, **Words**, and **Study**.
- Play imported recordings from the pronunciation menu. The card remembers the recording or voice you choose. [#10](https://github.com/khajiitvaper2017/SrsReader/issues/10)
- Mine or forget a word in the lookup popup. The word and its controls stay visible as you scroll.
- **Words** now shows definition previews and upcoming review dates. The reader scans off-screen text later and uses a default word tint of 30%.
- Updated the app and extension icons and made scrolling controls consistent across panels and dialogs.

### Sync and backups

- Start Google Drive sync from **Study** and see when changes are waiting to upload or sync needs your attention. [#7](https://github.com/khajiitvaper2017/SrsReader/issues/7)
- Preview what a reset or deletion will affect. A full reset can also remove the linked collection from Google Drive.

### Fixes

- Renaming or moving a deck keeps its cards linked. [#5](https://github.com/khajiitvaper2017/SrsReader/issues/5)
- Refreshing a frequency deck preserves cards you’ve studied.
- The reader recognizes converted Anki cards. [#6](https://github.com/khajiitvaper2017/SrsReader/issues/6)
- Cards keep their definitions when a dictionary entry has no reading. Imported phonetic readings take priority for pronunciation. [#9](https://github.com/khajiitvaper2017/SrsReader/issues/9)
- Converted Anki cards filter definitions by gender when the noun’s gender is known. [#11](https://github.com/khajiitvaper2017/SrsReader/issues/11)
- Lookup actions and word colors now match the displayed card and the way the word is used in the sentence.
- Mouse shortcuts work in nested lookups without triggering review actions. Selecting a German noun keeps its capitalization. [#8](https://github.com/khajiitvaper2017/SrsReader/issues/8)
- The reader uses German determiners to identify missing gender, number, and case information.
- Removing a block of text no longer prevents failed scans elsewhere on the page from retrying.
- Background cache updates no longer inflate the number of changes waiting to sync. [#12](https://github.com/khajiitvaper2017/SrsReader/issues/12)
- Improved Google Drive sync for large collections. Anki imports keep media linked to cards and retry failed background page loads in Chromium.
- Older backups restore using their original database version. Saving settings in two places at once no longer loses changes.
