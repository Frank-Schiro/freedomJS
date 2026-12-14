# ADR-10: U.S. Senate Contact Form Discovery & Generic Navigation Strategy

- **Status:** Proposed
- **Date:** 2026-12-13
- **Depends on:** ADR-02 (`docs/adrs/adr-02-security-model-and-store-compliance.md`), ADR-03 (`docs/adrs/adr-03-whitelisted-command-basis.md`), ADR-05 (`docs/adrs/adr-05-captcha-detection-and-modal-handoff.md`), ADR-06 (`docs/adrs/adr-06-manual-step-user-handoff.md`), ADR-07 (`docs/adrs/adr-07-canonical-congress-automation-example.md`), ADR-08 (`docs/adrs/adr-08-cross-origin-iframe-cookie-management.md`)
- **Project:** freedomJS v1.2.0

## Context

ADR-07 established the canonical House contact automation pattern across `*.house.gov` offices. While `examples/generic-congress-contact-demo.html` already allows `*.senate.gov` in its allowlist, U.S. Senate offices have a distinct discovery surface:

- There is no single unified contact form for all 100 Senators; each office hosts its own form on `*.senate.gov`.
- Unlike the House, `senate.gov` publishes an authoritative, machine-readable XML directory of all 100 sitting Senators:
  - Human directory: `https://www.senate.gov/senators/senators-contact.htm`
  - Machine-readable feed: `https://www.senate.gov/general/contact_information/senators_cfm.xml`
- Each `<member>` record includes an `<email>` URL, **but offices are inconsistent**: roughly half submit their direct constituent form URL while the other half submit a generic `/contact/` landing hub (e.g., `wyden.senate.gov/contact/` instead of `wyden.senate.gov/contact/email-ron/`).

To determine whether runtime Senate automation requires maintaining a pre-scraped URL database or can navigate generically from `senators_cfm.xml` at runtime, we surveyed all 100 sitting Senators' `<email>` links in December 2026.

## Empirical Analysis: Reaching the Contact Page (100-Senator Survey)

Out of **100** U.S. Senators in `senators_cfm.xml`:
- **96 / 100** have active constituent contact forms:
  - **42 / 96 (44%)** are **0-hop** — the `<email>` URL already renders the contact form (or HTTP-redirects directly to it).
  - **54 / 96 (56%)** are **1-hop** — the `<email>` URL loads a `/contact/` hub requiring one CTA click to reach the form.
- **4 / 100** were retiring/departing offices with closed or removed forms (`Durbin`, `Husted`, `Marshall`, `Shaheen`).

### 1-Hop CTA Link-Text Patterns (54 Hub Pages)

Of the **54** offices that land on a `/contact/` hub, **50 / 54 (92.6%)** are reached by just **6 link-text patterns** (covering **92 / 96 = 95.8%** of all active Senators), and adding a 7th catch-all pattern reaches **96 / 96 (100%)**:

```text
+---+--------------------------------------+-------+----------------------------------------------------------+
| # | CTA Link-Text Pattern                | Count | Notes / Examples                                         |
+---+--------------------------------------+-------+----------------------------------------------------------+
| 1 | Share Your Opinion                   |  17   | Most common WordPress Gravity Forms / Amend hub CTA      |
| 2 | Email <Name / Me / Senator>          |  15   | Includes "E-Mail Me About a Legislative Concern"         |
| 3 | Write (to) <Name>                    |   8   | e.g., "Write to Alex", "Write to LBR", "Write Martin"    |
| 4 | Contact <Name / Office>              |   5   | e.g., "Contact Tammy", "Contact Dave", "Contact my Office"|
| 5 | Share Your Thoughts                  |   3   | e.g., Cantwell, Reed, Schatz                             |
| 6 | Get In Touch                         |   2   | e.g., Alsobrooks, Cassidy                                |
| 7 | Comment / Opinion / Message Request  |   4   | "Questions & Comments", "Message Requests",              |
|   | (catch-all)                          |       | "Comment on an Issue...", "opinion or question..."       |
+---+--------------------------------------+-------+----------------------------------------------------------+
|   | Total 1-Hop Hubs                     |  54   | (+ 42 Direct / 0-Hop = 96 / 96 active Senate forms)      |
+---+--------------------------------------+-------+----------------------------------------------------------+
```

### Senate Form Platform Distribution (96 Active)

```text
+-----------------------------------+-------+------------------------------------------------------+
| Platform                          | Count | Primary DOM / Iframe Detection Signal                |
+-----------------------------------+-------+------------------------------------------------------+
| WordPress Gravity Forms           |  49   | form[id^="gform_"]                                   |
| Amend CMS (JS-mounted)            |  27   | div.amend-form-container[id^="form-"]                |
| ColdFusion / Senate IQ            |   6   | form[id^="form_"] with field_<UUID> controls         |
| WordPress Contact Form 7          |   5   | form.wpcf7-form (must require textarea / >=8 inputs) |
| Contact Gate Form                 |   5   | form#initialForm / form#contactForm                  |
| Senate IQ EForm Iframe            |   3   | iframe[src*="outreach.senate.gov/iqextranet"]        |
| Drupal Webform                    |   1   | Drupal webform (hydesmith.senate.gov)                |
+-----------------------------------+-------+------------------------------------------------------+
| Total Active                      |  96   | 79% (76/96) on Gravity Forms + Amend CMS alone       |
+-----------------------------------+-------+------------------------------------------------------+
```

## Decision: Zero-Scrape Runtime Navigation Strategy

Runtime Senate automation **does not require a pre-scraped deep-link database** and uses **no backend server**: `examples/senators_cfm.xml` is downloaded locally with `curl` (`curl -sS -o examples/senators_cfm.xml https://www.senate.gov/general/contact_information/senators_cfm.xml`) and converted to `examples/senate-reps.js` whenever a refresh is desired, powering `examples/senate-contact-demo.html` directly via `<script src="senate-reps.js"></script>`. Instead, use a generic State-to-Form flow driven directly by `senators_cfm.xml`:

1. **State Lookup:** User selects their state → look up the 2 sitting Senators and their `<email>` URLs from `examples/senate-reps.js` (generated from `examples/senators_cfm.xml`).
2. **Load & Detect Direct Form (0-Hop):** Load `<email>` inside the allowlisted `*.senate.gov` iframe and check for an active constituent form:
   - `div.amend-form-container`, `form[id^="gform_"]`, `form#initialForm`, `form#contactForm`,
   - any non-search, non-newsletter `<form>` containing a `<textarea>` or `>= 8` non-hidden controls (avoiding 5-field `/contact/` hub newsletter CF7 forms such as `sanders.senate.gov/contact/`), or
   - an embedded non-self `iframe[src*="outreach.senate.gov/iqextranet"]` (already permitted by `*.senate.gov`).
3. **Generic 1-Hop Hub Click:** If no direct form is detected, click the highest-priority same-host link matching the **6–7 CTA text patterns** in the table above, explicitly excluding non-constituent links (`newsletter`, `scheduling`, `meeting`, `tour`, `flag`, `press`, `office-locations`, `casework`, `federal agency`, `grant`, `intern`, `academy`, `lang=es`).
4. **Why CTA Text Beats URL-Slug Guessing:** Destination slugs vary unpredictably by first name or initials (`/email-ron/`, `/write-to-lbr/`, `/contact-dave/`, `/help/email-tammy`), whereas clicking the hub CTA text requires zero per-senator knowledge and self-heals across site redesigns and new Congresses.
5. **Fallback:** If no form appears after 1 hop (e.g., retiring/departing office, WAF interstitial, or bespoke layout), hand off cleanly via `manualStep` (ADR-06).

## Coverage Summary (`examples/congress-questions.js`)

With the generic `CONGRESS_FORM_DATASET` rules in `examples/congress-questions.js` (requiring zero changes to `src/background.js`):

- **Form Discovery & Navigation — 96 / 96 active Senate offices (100%):**
  - **42 / 96** direct (0-hop) forms isolated via `:has(textarea)`-guarded platform scopes (`form[id^="gform_"]`, `.amend-form-container`, `form[id^="form_"]`, `form.wpcf7-form`, `form#initialForm`, `form[action*="EForm.aspx"]`, Drupal Webform, Elementor), avoiding header search and hub/footer newsletter forms.
  - **54 / 96** one-hop `/contact/` hubs reached cleanly via the 6–7 generic CTA patterns and service-link exclusions (`0` false-positive clicks on newsletter, scheduling, casework, tour, press, or Spanish links).
- **Automated Field Completion (up to final Submit) — ~97% (93–94 / 96 active Senate offices):**
  - Covers core constituent fields across all 7 platforms — including all Step-1 gated and JS-mounted forms — handling Gravity Forms compound Name subfields (`.3`/`.6`), `Street Address (1)` / `Street Address (2)` / `Address*` and Elementor `address_1` / `address_2`, Amend CMS `validate[...]` email and primary-phone disambiguation (preventing collisions with newsletter checkboxes and optional `Alternate Phone Number` inputs), hyphenated `Verify E-mail`, conditional `How Can I Help You` / `Message Topic` intent gates, `<select>` issue dropdowns labeled `Subject*`, newsletter/enews opt-out checkboxes, and `<textarea>` message prioritization.
  - Handles Step-1 gate buttons (`button#initialSubmit`, `#zip-submit`, `gform_next_button`, `Get Started`) while excluding `.sr-only` hidden submit buttons, plus JetPopup overlay dismissal.
- **Expected Human-in-the-Loop Handoffs:**
  - **CAPTCHA (`solveCaptcha`, ADR-05):** 68 / 96 forms include an inline CAPTCHA; automation pauses in the Spotlight Modal and resumes once solved.
  - **Step-1 Gates (12 / 96):** First-name, ZIP, and topic gates advance automatically to Step 2, which completes using the same generic question loop.
  - **Bespoke / Office-Specific Fields & Final Submit (`manualStep`, ADR-06):** Only ~2–3 active offices require a manual click/input for a non-standard control (e.g., required radio subscribe toggle or `Other Prefix` free-text), and final submission always hands off to the user for review.

## Consequences

### Pros
- **Self-healing & zero maintenance:** No hardcoded 100-URL table to rot after elections or CMS migrations.
- **96/96 discovery coverage** and **~97% end-to-end required-field completion (minus Submit)** across active Senate offices using standard write-only `exists`/`fill`/`select`/`check`/`click` primitives (ADR-03).
- **Naturally scoped** to `['*.senate.gov']` (covering both member sites and `outreach.senate.gov/iqextranet` embedded iframes) and directly strengthens House (`*.house.gov`) hub and form handling in the shared dataset.

### Cons & Open Follow-Ups
- **JS-mounted & gated forms (Amend CMS + Contact Gate = 32 offices):** Require waiting for async form mount and advancing through Step-1 first-name/ZIP/topic gates before Step-2 fields appear.
- **Bespoke office-specific controls:** Rare non-standard controls (e.g., 40+ topic checkboxes or custom residency/history dropdowns) intentionally fall back to `manualStep` rather than adding fragile one-off rules.
