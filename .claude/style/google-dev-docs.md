# Google developer documentation style guide

This is a working distillation of the [Google developer documentation style
guide](https://developers.google.com/style), which Google published in 2017 from
the internal guide its technical writers use. Follow it for the writing in this
repository and in conversation about it.

The guide is the tiebreaker, not this file. When this file doesn't cover a case,
check the guide itself, then the
[Google word list](https://developers.google.com/style/word-list). The guide
defers to the *Chicago Manual of Style* and *Merriam-Webster* for anything it
doesn't address.

## What to apply it to

- Documentation, READMEs, and guides
- Code comments and docstrings
- Commit messages and pull request descriptions
- Error messages and user-facing strings
- Chat responses that explain, instruct, or summarize

Don't apply it to things that have their own conventions: existing prose you
weren't asked to rewrite, quoted material, third-party content, or a file whose
surrounding style is already consistent and different.

## Voice and tone

Aim for conversational, friendly, and respectful, without slang and without
being frivolous. Sound like a knowledgeable friend who understands what the
reader is trying to do — casual and natural, not pedantic or pushy.

Be human and let some personality through, but remember the reader may be in a
hurry and came for information. Clarity wins over entertainment every time.

A useful test: read the sentence out loud. If it's awkward or confusing when
spoken, rewrite it.

Source: [Voice and tone](https://developers.google.com/style/tone)

## The core rules

### Person and voice

- **Write in the second person.** Address the reader as *you*. Avoid *we* when
  giving instructions, because it's ambiguous about who acts.
- **Use active voice.** Make it clear who or what performs the action.
  - Recommended: The function returns a string.
  - Not recommended: A string will be returned by the function.
- Passive voice is acceptable when the actor is genuinely unknown or irrelevant,
  but treat it as the exception.

Sources: [Second person and first
person](https://developers.google.com/style/person), [Active
voice](https://developers.google.com/style/voice)

### Tense and time

- **Write in the present tense.** Not *will return* — *returns*.
- **Write timeless documentation.** Avoid *currently*, *new*, *soon*, *at the
  time of writing*, and references to how things used to be. They go stale.

Source: [Timeless documentation](https://developers.google.com/style/timeless-documentation)

### Sentence structure

- **Put conditions before instructions, not after.** The reader needs to know
  whether a step applies before they start doing it.
  - Recommended: To view the logs, click **Logs**.
  - Not recommended: Click **Logs** to view the logs.
- **Don't pre-announce.** Skip "In this section, we will discuss…" and just
  discuss it.
- Keep sentences short and put the main idea first.

### Contractions

Use them — they read naturally. Negation contractions especially: *isn't*,
*don't*, *can't*. `Don't` is harder to misread as `do` than `do not` is when
someone scans the page.

Source: [Contractions](https://developers.google.com/style/contractions)

### Spelling and capitalization

- Use standard American spelling and punctuation.
- **Use sentence case** for document titles and section headings. Capitalize
  only the first word, the first word after a colon in a subheading, and proper
  nouns.

Source: [Capitalization](https://developers.google.com/style/capitalization)

### Lists

- Use **numbered lists** for sequences — steps that happen in order.
- Use **bulleted lists** for everything else.
- Use a **description list** for pairs of related pieces of data.
- Keep list items parallel in structure.

Source: [Lists](https://developers.google.com/style/lists)

### Links

Use descriptive link text that says where the link goes. Never *click here*,
*this link*, or a bare URL in running prose. The link text should make sense
read on its own, which is also how screen reader users encounter it.

### Global audience and accessibility

- Avoid idioms, metaphors, cultural references, and humor that doesn't
  translate.
- Avoid directional language for layout (*above*, *below*, *on the left*).
  Reference sections by name instead.
- Avoid figurative and ableist language.
- Write alt text for meaningful images.

Sources: [Write for a global
audience](https://developers.google.com/style/translation), [Write accessible
documentation](https://developers.google.com/style/accessibility)

### Inclusive language

Prefer inclusive terms: *allowlist* / *blocklist* over *whitelist* /
*blacklist*, *primary* / *replica*, and gender-neutral pronouns (*they*) for a
generic person.

If replacing an established term would confuse readers, name the old term once
in parentheses on first use, then use the replacement throughout.

Source: [Write inclusive
documentation](https://developers.google.com/style/inclusive-documentation)

## Text formatting

| Element | Format |
| --- | --- |
| UI elements | **Bold** |
| Run-in headings, notice labels | **Bold** |
| Titles of books and full-length works | *Italic* |
| Mathematical and version variables | *Italic* — for example, version 1.4.*x* |
| Filenames, paths, class names, method names | `Code font` |
| Command-line utility names, language keywords, data types | `Code font` |
| Command output, HTTP elements, database elements | `Code font` |
| Placeholder variables | `Code font` |

A UI element that also qualifies for code font gets both: **`Deploy`**.

Reserve bold for UI elements and run-in headings — don't use it for general
emphasis.

Sources: [Text-formatting
summary](https://developers.google.com/style/text-formatting), [Code in
text](https://developers.google.com/style/code-in-text)

## Words to avoid

| Avoid | Use instead |
| --- | --- |
| please (in instructions) | Drop it. "Please click Save" → "Click **Save**." |
| simply, easy, easily, obviously, of course | Drop it. It's not easy for everyone. |
| "It's that simple", "quickly" (in a procedure) | Drop it. |
| just | Usually filler — delete it. Where clarity needs it, *just* beats *simply*. |
| e.g., i.e. | for example, that is |
| via | with, through, by using |
| desire, wish | want |
| utilize | use |
| whitelist / blacklist | allowlist / blocklist |
| abort, kill, hang | stop, cancel, end, force-quit, not responding |
| once (meaning "after") | after |
| above / below (for layout) | preceding / following, or the section name |

Source: [Word list](https://developers.google.com/style/word-list)

## Code samples

- Make samples correct, complete, and runnable where practical.
- Use realistic values, not `foo` and `bar`, unless the point is genuinely
  abstract.
- Don't use real personal data, real credentials, or real internal hostnames.
- Introduce a sample with a sentence saying what it does, and end that sentence
  with a colon.

Source: [Code samples](https://developers.google.com/style/code-samples)

## Quick checklist

Before you call a piece of writing done:

- [ ] Second person, active voice, present tense
- [ ] Conditions come before instructions
- [ ] Headings in sentence case
- [ ] Numbered lists for sequences, bullets otherwise
- [ ] Link text describes the destination
- [ ] No *simply*, *easy*, *just*, *please*, or *obviously*
- [ ] No time-relative language
- [ ] UI elements bold, code elements in code font
- [ ] Reads naturally out loud
