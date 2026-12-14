// Canonical U.S. Congress Contact Form Question Dataset (freedomJS)
// Loaded via <script src="congress-questions.js"></script> (no fetch required).
//
// Ordering rule:
//   Questions AND candidates within each question are ordered strictly
//   MOST SPECIFIC -> BROADEST so specific fields (e.g. confirmEmail, address2,
//   zip4, phoneType, subject) always run before broader fields (email, street,
//   zip, phone, message). Combined with exists().count ambiguity checks and
//   is_filled pre-checks, the engine can re-run this full list on every page
//   of any 1-to-N page Congressional contact wizard regardless of field order.

(() => {
  // Shared exclusion tail for landingButtons (ADR-10): blocks non-constituent
  // service links (newsletter, scheduling, casework, tour, flag, press, Spanish,
  // bare /contact self-loops, and header/footer nav dropdowns).
  const SAFE_LANDING_A =
    'a:not([href^="mailto:" i]):not([href^="tel:" i]):not([href*="#"])' +
    ':not([href*="newsletter" i]):not([href*="e-news" i]):not([href*="enews" i]):not([href*="sign-up" i]):not([href*="signup" i])' +
    ':not([href*="schedul" i]):not([href*="meeting" i]):not([href*="tour" i]):not([href*="flag" i])' +
    ':not([href*="press" i]):not([href*="media" i]):not([href*="newsroom" i]):not([href*="location" i])' +
    ':not([href*="casework" i]):not([href*="federal-agenc" i]):not([href*="help-with" i]):not([href*="/help" i])' +
    ':not([href*="greeting" i]):not([href*="proclamation" i]):not([href*="message-request" i]):not([href*="whistleblower" i])' +
    ':not([href*="grant" i]):not([href*="intern" i]):not([href*="academy" i]):not([href*="website-feedback" i])' +
    ':not([href*="espanol" i]):not([href*="contacto" i]):not([href*="lang=es" i]):not([href*="/es/" i]):not([href*="/es-mx/" i])' +
    ':not([href$="/contact" i]):not([href$="/contact/" i]):not([href$="/contact-landing" i]):not([href$="/contact-landing/" i])' +
    ':not([class*="SiteNav" i]):not([class*="MobileNav" i]):not([class*="FooterNav" i]):not([class*="PageNav" i]):not([class*="BannerNav" i])' +
    ':not([class*="sub-item" i]):not([class*="menu-item" i]):not([class*="mega-menu" i]):not([class*="sub-level-link" i])';

  const SAFE_CONTACT_LINK = `${SAFE_LANDING_A}[href*="contact" i], ${SAFE_LANDING_A}[href*="connect" i], ${SAFE_LANDING_A}[href*="email" i], ${SAFE_LANDING_A}[href*="e-mail" i], ${SAFE_LANDING_A}[href*="write" i], ${SAFE_LANDING_A}[href*="opinion" i]`;

window.CONGRESS_FORM_DATASET = {
  maxWizardPages: 6,
  gateSubmitMaxFilled: 5,

  // Ordered container scopes to isolate the active contact <form> from
  // header Search forms and footer/hub Newsletter Sign-Up forms.
  formScopes: [
    'main form[id^="gform_"]:has(textarea)',
    'form[id^="gform_"]:has(textarea)',
    'form[id*="webform" i]',
    'form[class*="webform" i]',
    'main form.wpcf7-form:has(textarea)',
    'form.wpcf7-form:has(textarea)',
    'form#initialForm',
    '.amend-form-container form',
    '.amend-form-container',
    'form[id^="form_"]:has(textarea)',
    'form[action*="EForm.aspx" i]',
    'main form.elementor-form:has(textarea):not([name*="newsletter" i]):not([id*="newsletter" i])',
    'form[id*="writeyourrep" i]',
    'form[action*="writeyourrep" i]',
    'form[id*="contact" i]',
    'form[class*="contact" i]',
    'form[action*="contact" i]',
    'main form[id^="gform_"]:not([name*="newsletter" i])',
    'form.wpcf7-form:not([id*="newsletter" i]):not([class*="newsletter" i])',
    'main form:not([role="search"]):not([id*="search" i]):not([class*="search" i]):not([action*="search" i]):not([name*="newsletter" i]):not([id*="newsletter" i]):not([class*="newsletter" i]):not([action*="newsletter" i])',
    'form:not([role="search"]):not([id*="search" i]):not([class*="search" i]):not([action*="search" i]):not([name*="newsletter" i]):not([id*="newsletter" i]):not([class*="newsletter" i]):not([action*="newsletter" i])',
    'main'
  ],

  // Optional blocking welcome / cookie modals dismissed before Page 1.
  overlayCloseSelectors: [
    { selector: 'button[aria-label="Close"], button[aria-label="Close modal" i], button[aria-label="Close popup" i], button.jet-popup__close-button', visible: true },
    { selector: '[role="dialog"] button[aria-label*="close" i], [role="dialog"] [class*="close" i]', visible: true },
    { selector: '[class*="modal" i] button[aria-label*="close" i], [class*="popup" i] button[aria-label*="close" i]', visible: true },
    { selector: '[class*="welcome" i] button, [id*="welcome" i] button', text: 'Close', visible: true }
  ],

  // Safe multi-page wizard advance buttons (NEVER matches final Submit / Send).
  nextButtons: [
    { selector: 'button#initialSubmit:not([disabled])', visible: true },
    { selector: 'button#zip-submit:not([disabled])', visible: true },
    { selector: 'input.gform_next_button:not([disabled]), button.gform_next_button:not([disabled])', visible: true },
    { selector: 'input[type="submit"][value*="Go To Next Step" i]:not([disabled])', visible: true },
    { selector: 'input[type="submit"][value*="Next Page" i]:not([disabled]), input[type="button"][value*="Next Page" i]:not([disabled])', visible: true },
    { selector: 'input[type="submit"][value*="Next Step" i]:not([disabled]), input[type="button"][value*="Next Step" i]:not([disabled])', visible: true },
    { selector: 'input[id*="wizard-next" i]:not([disabled]), button[id*="wizard-next" i]:not([disabled]), input[name*="wizard_next" i]:not([disabled])', visible: true },
    { selector: 'input[type="submit"][value*="Next" i]:not([disabled]), input[type="button"][value*="Next" i]:not([disabled])', visible: true },
    { selector: 'input[type="submit"][value*="Continue" i]:not([disabled]), input[type="button"][value*="Continue" i]:not([disabled])', visible: true },
    { selector: 'input[type="submit"][value*="Verify" i]:not([disabled])', visible: true },
    { selector: 'input[type="submit"][value*="Find" i]:not([disabled])', visible: true },
    { selector: 'input[type="submit"][value*="Lookup" i]:not([disabled])', visible: true },
    { selector: 'button:not([disabled]), a[role="button"], [role="button"]', text: 'Go To Next Step', visible: true },
    { selector: 'button:not([disabled]), a[role="button"], [role="button"]', text: 'Next Page', visible: true },
    { selector: 'button:not([disabled]), a[role="button"], [role="button"]', text: 'Next Step', visible: true },
    { selector: 'button:not([disabled]), a[role="button"], [role="button"]', text: 'Next', visible: true },
    { selector: 'button:not([disabled]), a[role="button"], [role="button"]', text: 'Continue', visible: true },
    { selector: 'button:not([disabled]), a[role="button"], [role="button"]', text: 'Get Started', visible: true },
    { selector: 'button:not([disabled]), a[role="button"], [role="button"]', text: 'Verify', visible: true },
    { selector: 'button:not([disabled]), a[role="button"], [role="button"]', text: 'Find', visible: true }
  ],

  // Fallback Submit buttons — ONLY eligible on early address/ZIP gates
  // when totalFilled < gateSubmitMaxFilled (5) AND message has NOT been filled.
  gateSubmitButtons: [
    { selector: 'button#initialSubmit:not([disabled])', visible: true },
    { selector: 'button[type="submit"]:not([disabled]):not([id*="search" i]):not(.sr-only):not(.visually-hidden)', visible: true },
    { selector: 'button:not([type="button"]):not([type="reset"]):not([disabled]):not([id*="search" i]):not([aria-label*="search" i]):not(.sr-only):not(.visually-hidden)', visible: true },
    { selector: 'input[type="submit"]:not([disabled]):not([value="Search" i]):not([id*="search" i])', visible: true }
  ],

  // Landing-page hub CTAs (ADR-10) — ONLY eligible when totalFilled === 0
  // (handles House & Senate offices whose /contact page links to the actual form).
  landingButtons: [
    // Tier 1: Direct form-endpoint hrefs (House ZIP/address gates & explicit form URLs)
    { selector: `${SAFE_LANDING_A}[href*="address_authentication" i], ${SAFE_LANDING_A}[href*="zip_authentication" i], ${SAFE_LANDING_A}[href*="writeyourrep" i]`, visible: true },
    { selector: `${SAFE_LANDING_A}[href*="/contact-form" i], ${SAFE_LANDING_A}[href*="/email/form" i], ${SAFE_LANDING_A}[href*="p=ContactForm" i], ${SAFE_LANDING_A}[href*="/contactform" i]`, visible: true },

    // Tier 2: ADR-10's 6-7 generic CTA link-text patterns (most specific -> broadest)
    { selector: SAFE_CONTACT_LINK, text: 'Share Your Opinion', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Share Your Thoughts', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Send an Email', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Send Me an Email', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Email Me', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'E-Mail Me', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Email the Representative', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Email the Senator', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Email Senator', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Write to Me', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Write to ', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Get In Touch', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Contact Representative', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Contact Senator', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Contact my Office', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Contact Me', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Questions & Comments', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Questions and Comments', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'Comment on an Issue', visible: true },
    { selector: SAFE_CONTACT_LINK, text: 'opinion or question', visible: true },

    // Tier 3: Specific safe sub-paths (catches icon/SVG-noise cards like "ContactDave" / "EmailTodd→")
    { selector: `${SAFE_LANDING_A}[href*="share-your-opinion" i], ${SAFE_LANDING_A}[href*="share-opinion" i], ${SAFE_LANDING_A}[href*="share-your-thoughts" i]`, visible: true },
    { selector: `${SAFE_LANDING_A}[href*="questions-and-comments" i], ${SAFE_LANDING_A}[href*="comment-on-an-issue" i]`, visible: true },
    { selector: `${SAFE_LANDING_A}[href*="email-me" i], ${SAFE_LANDING_A}[href*="e-mail-me" i]`, visible: true },
    { selector: `${SAFE_LANDING_A}[href*="/write-to-" i], ${SAFE_LANDING_A}[href*="/write-" i]`, visible: true },
    { selector: `${SAFE_LANDING_A}[href*="/email-" i], ${SAFE_LANDING_A}[href*="/e-mail-" i]`, visible: true },
    { selector: `${SAFE_LANDING_A}[href*="get-in-touch" i]`, visible: true },
    { selector: `${SAFE_LANDING_A}[href*="/contact/email" i], ${SAFE_LANDING_A}[href*="/contact/contact-" i]`, visible: true },

    // Tier 4: Broadest safe fallbacks
    { selector: `${SAFE_LANDING_A}[href*="/contact/connect" i]`, text: 'Email', visible: true },
    { selector: `${SAFE_LANDING_A}[href*="email" i]`, text: 'Email', visible: true }
  ],

  // Ordered canonical Congressional contact questions (specific -> broad).
  // Append new questions here whenever a new office introduces a new field.
  questions: [
    // Conditional-logic intent gates FIRST so selecting "Share your opinion" reveals
    // the rest of the form before Name/Address/Contact fields run in the same pass.
    {
      key: 'helpType',
      label: 'How Can We Help',
      kind: 'topic',
      defaultValue: 'Share your opinion',
      fallbacks: ['Share an opinion', 'Comment on Legislation', 'Comment on an Issue', 'contact', 'Opinion', 'Legislation', 'General', 'Other'],
      candidates: [
        { labelText: 'How Can I Help You', visible: true },
        { labelText: 'What can we help you with', visible: true },
        { labelText: 'How can we help', visible: true }
      ]
    },
    {
      key: 'prefix',
      label: 'Prefix',
      kind: 'dropdown',
      profileKey: 'prefix',
      candidates: [
        { labelText: 'Prefix', visible: true },
        { labelText: 'Honorific', visible: true },
        { labelText: 'Salutation', visible: true },
        { selector: 'select[name*="prefix" i]', visible: true },
        { selector: 'select[name*="honorific" i]', visible: true },
        { selector: 'select[name*="salutation" i]', visible: true },
        { selector: 'select[id*="prefix" i], select[id*="honorific" i]', visible: true },
        { selector: '[role="combobox"][aria-label*="prefix" i]', visible: true },
        { labelText: 'Title', visible: true }
      ]
    },
    {
      key: 'firstName',
      label: 'First Name',
      kind: 'text',
      profileKey: 'firstName',
      candidates: [
        { labelText: 'First Name', visible: true },
        { labelText: 'Given Name', visible: true },
        { labelText: 'firstName', visible: true },
        { selector: 'input[name*="first_name" i]', visible: true },
        { selector: 'input[name*="firstname" i]', visible: true },
        { selector: 'input[autocomplete="given-name"]', visible: true },
        { selector: 'input[name*="first" i]:not([type="hidden"])', visible: true },
        { selector: 'input[type="text"][name$=".3" i][id$="_3"]', visible: true },
        { labelText: 'First', visible: true }
      ]
    },
    {
      key: 'mi',
      label: 'Middle Initial',
      kind: 'text',
      profileKey: 'mi',
      candidates: [
        { labelText: 'Middle Initial', visible: true },
        { labelText: 'Middle Name', visible: true },
        { selector: 'input[name*="middle" i]', visible: true },
        { selector: 'input[name*="_mi" i], input[name="mi" i], input[id*="-mi-" i], input[id$="-mi" i]', visible: true },
        { selector: 'input[autocomplete="additional-name"]', visible: true }
      ]
    },
    {
      key: 'lastName',
      label: 'Last Name',
      kind: 'text',
      profileKey: 'lastName',
      candidates: [
        { labelText: 'Last Name', visible: true },
        { labelText: 'Family Name', visible: true },
        { labelText: 'Surname', visible: true },
        { labelText: 'lastName', visible: true },
        { selector: 'input[name*="last_name" i]', visible: true },
        { selector: 'input[name*="lastname" i]', visible: true },
        { selector: 'input[autocomplete="family-name"]', visible: true },
        { selector: 'input[name*="last" i]:not([type="hidden"])', visible: true },
        { selector: 'input[type="text"][name$=".6" i][id$="_6"]', visible: true },
        { labelText: 'Last', visible: true }
      ]
    },
    {
      key: 'suffix',
      label: 'Suffix',
      kind: 'dropdown',
      profileKey: 'suffix',
      candidates: [
        { labelText: 'Suffix', visible: true },
        { selector: 'select[name*="suffix" i]', visible: true },
        { selector: 'select[id*="suffix" i]', visible: true },
        { selector: 'input[name*="suffix" i]', visible: true }
      ]
    },
    {
      key: 'organization',
      label: 'Organization',
      kind: 'text',
      profileKey: 'organization',
      candidates: [
        { labelText: 'Company / Organization', visible: true },
        { labelText: 'Organization', visible: true },
        { selector: 'input[name*="organization" i], input[name*="company" i]', visible: true },
        { selector: 'input[autocomplete="organization"]', visible: true }
      ]
    },
    // Address Line 2 BEFORE Street Address so specific "Address 2" / "Continued" runs before broad "Address"
    {
      key: 'address2',
      label: 'Address 2',
      kind: 'text',
      profileKey: 'address2',
      candidates: [
        { labelText: 'Street Address (Continued)', visible: true },
        { labelText: 'Address (Continued)', visible: true },
        { labelText: 'Street Address (2)', visible: true },
        { labelText: 'Mailing Address (2)', visible: true },
        { labelText: 'Address Line 2', visible: true },
        { labelText: 'Address 2', visible: true },
        { labelText: 'streetAddress2', visible: true },
        { selector: 'input[name*="address_line2" i]', visible: true },
        { selector: 'input[name*="address_2" i]', visible: true },
        { selector: 'input[name*="address2" i]', visible: true },
        { selector: 'input[name*="street" i][name*="2" i], input[name*="address" i][name*="cont" i]', visible: true },
        { selector: 'input[autocomplete="address-line2"]', visible: true },
        { selector: 'input[placeholder*="Address 2" i], input[placeholder*="Address Line 2" i]', visible: true },
        { labelText: 'Apt', visible: true },
        { labelText: 'Suite', visible: true }
      ]
    },
    {
      key: 'street',
      label: 'Street Address',
      kind: 'text',
      profileKey: 'street',
      autocomplete: true,
      candidates: [
        { selector: 'input[name$="[address]" i]', visible: true },
        { selector: 'input[name*="address_line1" i]', visible: true },
        { selector: 'input[name*="address_1" i]', visible: true },
        { selector: 'input[name*="address1" i]', visible: true },
        { selector: 'input[autocomplete="street-address"]', visible: true },
        { selector: 'input[autocomplete="address-line1"]', visible: true },
        { labelText: 'Street Address (1)', visible: true },
        { labelText: 'Mailing Address (1)', visible: true },
        { labelText: 'Address Line 1', visible: true },
        { labelText: 'Address 1', visible: true },
        { labelText: 'Street Address', visible: true },
        { labelText: 'Street', visible: true },
        { selector: 'input[name*="street" i]:not([name*="2" i]):not([name*="cont" i])', visible: true },
        { selector: 'input[placeholder*="Address 1" i], input[placeholder*="Street Address" i]', visible: true },
        { labelText: 'Address*', visible: true },
        { labelText: 'Address *', visible: true },
        { labelText: 'Address:*', visible: true },
        { labelText: 'Address', visible: true }
      ]
    },
    {
      key: 'city',
      label: 'City',
      kind: 'text',
      profileKey: 'city',
      candidates: [
        { labelText: 'City', visible: true },
        { selector: 'input[name*="locality" i]', visible: true },
        { selector: 'input[name*="city" i]', visible: true },
        { selector: 'input[autocomplete="address-level2"]', visible: true }
      ]
    },
    {
      key: 'state',
      label: 'State',
      kind: 'state',
      profileKey: 'stateCode',
      labelProfileKey: 'stateName',
      candidates: [
        { labelText: 'State', visible: true },
        { selector: 'select[name*="administrative_area" i]', visible: true },
        { selector: 'select[name*="state" i]', visible: true },
        { selector: 'select[id*="state" i]', visible: true },
        { selector: 'input[name*="state" i]', visible: true },
        { selector: '[role="combobox"][aria-label*="state" i]', visible: true }
      ]
    },
    {
      key: 'country',
      label: 'Country',
      kind: 'dropdown',
      profileKey: 'country',
      candidates: [
        { selector: 'select[name*="country" i]', visible: true },
        { selector: 'select[id*="country" i]', visible: true },
        { selector: 'select[autocomplete="country-name"], select[autocomplete="country"]', visible: true },
        { labelText: 'Country', visible: true }
      ]
    },
    // ZIP+4 BEFORE ZIP Code so specific zip4 never collides with broad zip
    {
      key: 'zip4',
      label: 'ZIP+4',
      kind: 'text',
      profileKey: 'zip4',
      candidates: [
        { selector: 'input[name*="zip4" i], input[id*="zip4" i]', visible: true },
        { labelText: 'ZIP+4', visible: true },
        { labelText: '+4', visible: true }
      ]
    },
    {
      key: 'zip',
      label: 'ZIP Code',
      kind: 'text',
      profileKey: 'zip',
      candidates: [
        { selector: 'input[name*="zip5" i], input[id*="zip5" i]', visible: true },
        { selector: 'input[name*="zip" i]:not([name*="zip4" i])', visible: true },
        { selector: 'input[name*="postal" i]', visible: true },
        { selector: 'input[autocomplete="postal-code"]', visible: true },
        { labelText: 'ZIP Code', visible: true },
        { labelText: 'Postal Code', visible: true },
        { labelText: 'Zip', visible: true }
      ]
    },
    // Confirm Email BEFORE Email so "Confirm Email" runs before broad "Email"
    {
      key: 'confirmEmail',
      label: 'Confirm Email',
      kind: 'text',
      profileKey: 'email',
      candidates: [
        { labelText: 'Confirm Email', visible: true },
        { labelText: 'Confirm E-mail', visible: true },
        { labelText: 'Verify Email', visible: true },
        { labelText: 'Verify E-mail', visible: true },
        { labelText: 'Re-enter Email', visible: true },
        { labelText: 'Re-enter E-mail', visible: true },
        { selector: 'input[name*="confirm" i][name*="email" i]', visible: true },
        { selector: 'input[id*="confirm" i][id*="email" i]', visible: true }
      ]
    },
    {
      key: 'email',
      label: 'Email',
      kind: 'text',
      profileKey: 'email',
      candidates: [
        { selector: 'input[type="email"]:not([name*="confirm" i])', visible: true },
        { selector: 'input[name*="email" i]:not([name*="confirm" i]):not([type="checkbox"]):not([type="radio"])', visible: true },
        { selector: 'input[id="email" i]:not([type="checkbox"]):not([type="radio"]), input[class*="email" i]:not([type="checkbox"]):not([type="radio"])', visible: true },
        { selector: 'input[autocomplete="email"]', visible: true },
        { labelText: 'Email Address', visible: true },
        { labelText: 'E-mail', visible: true },
        { labelText: 'Email', visible: true }
      ]
    },
    // Phone Type BEFORE Phone so "Phone Type" runs before broad "Phone"
    {
      key: 'phoneType',
      label: 'Phone Type',
      kind: 'dropdown',
      profileKey: 'phoneType',
      candidates: [
        { labelText: 'Phone Type', visible: true },
        { labelText: 'Telephone Type', visible: true },
        { selector: 'select[name*="phone_type" i], select[name*="phonetype" i]', visible: true },
        { selector: 'select[id*="phone-type" i], select[id*="phone_type" i]', visible: true }
      ]
    },
    {
      key: 'phone',
      label: 'Phone',
      kind: 'text',
      profileKey: 'phone',
      candidates: [
        { labelText: 'Home Phone', visible: true },
        { labelText: 'Preferred Phone', visible: true },
        { labelText: 'Primary Phone', visible: true },
        { selector: 'input[type="tel"][name*="home" i], input[name*="home_phone" i], input[name*="homephone" i]', visible: true },
        { selector: 'input[class*="validate" i][class*="phone" i]:not([type="checkbox"]):not([type="radio"])', visible: true },
        { selector: 'input[type="tel"][aria-required="true"]', visible: true },
        { selector: 'input[type="tel"]:not([name*="alt" i]):not([name*="work" i]):not([name*="cell" i]):not([name*="other" i]):not([name*="secondary" i]):not([id*="alt" i]):not([id*="work" i]):not([id*="cell" i])', visible: true },
        { selector: 'input[type="tel"]', visible: true },
        { selector: 'input[name*="phone" i]:not([name*="type" i]):not([name*="alt" i]):not([name*="work" i]):not([name*="cell" i]):not([type="checkbox"]):not([type="radio"])', visible: true },
        { selector: 'input[autocomplete="tel"]', visible: true },
        { labelText: 'Phone Number *', visible: true },
        { labelText: 'Phone Number*', visible: true },
        { labelText: 'Phone Number', visible: true },
        { labelText: 'Telephone', visible: true },
        { labelText: 'Phone', visible: true }
      ]
    },
    {
      key: 'topic',
      label: 'Issue / Topic',
      kind: 'topic',
      profileKey: 'topic',
      fallbacks: ['Other', 'General', 'Government', 'Technology', 'Constituent Services'],
      candidates: [
        { selector: 'select[name*="issue" i]', visible: true },
        { selector: 'select[name*="topic" i]', visible: true },
        { selector: 'select[id*="issue" i]', visible: true },
        { selector: 'select[id*="topic" i]', visible: true },
        { labelText: 'Select a Topic', visible: true },
        { labelText: 'Subject Area', visible: true },
        { labelText: 'Issue', visible: true },
        { labelText: 'Topic', visible: true },
        { selector: 'select', text: 'Subject', visible: true },
        { selector: 'select', text: 'Agriculture', visible: true }
      ]
    },
    {
      key: 'wantResponse',
      label: 'Would You Like a Response?',
      kind: 'yesno',
      profileKey: 'wantResponse',
      candidates: [
        { labelText: 'Would you like a response', visible: true },
        { labelText: 'would like a response', visible: true },
        { labelText: 'Request a response', visible: true },
        { labelText: 'Require a response', visible: true },
        { labelText: 'response required', visible: true },
        { labelText: 'Response requested', visible: true },
        { selector: 'select[name*="response" i], select[id*="response" i]', visible: true },
        { selector: 'input[type="radio"][name*="response" i], input[type="radio"][name*="reply" i]', visible: true },
        { selector: 'input[type="checkbox"][name*="response" i], input[type="checkbox"][id*="response" i]', visible: true }
      ]
    },
    {
      key: 'newsletter',
      label: 'Newsletter / Updates',
      kind: 'checkbox',
      checked: false,
      candidates: [
        { labelText: 'Newsletter', visible: true },
        { labelText: 'Subscribe to updates', visible: true },
        { labelText: 'Sign up for updates', visible: true },
        { labelText: 'Yes, Please Sign me Up', visible: true },
        { labelText: 'e-mail updates', visible: true },
        { labelText: 'email updates', visible: true },
        { labelText: 'enews', visible: true },
        { selector: 'input[type="checkbox"][name*="newsletter" i], input[type="checkbox"][id*="newsletter" i], input[type="checkbox"][id*="affl_toggle" i], input[type="checkbox"][name*="subscribe" i], input[type="checkbox"][name*="updates" i]', visible: true }
      ]
    },
    // Subject BEFORE Message so "Message Subject*" runs before broad "Message"
    {
      key: 'subject',
      label: 'Subject',
      kind: 'text',
      profileKey: 'subject',
      candidates: [
        { labelText: 'Message Subject', visible: true },
        { labelText: 'Subject', visible: true },
        { selector: 'input[name*="subject" i]', visible: true },
        { selector: 'input[id*="subject" i]', visible: true }
      ]
    },
    {
      key: 'message',
      label: 'Message',
      kind: 'text',
      profileKey: 'message',
      candidates: [
        { selector: 'textarea[name*="message" i]:not([name*="captcha" i])', visible: true },
        { selector: 'textarea[name*="comment" i]:not([name*="captcha" i])', visible: true },
        { selector: 'textarea[name*="body" i]:not([name*="captcha" i])', visible: true },
        { selector: 'textarea:not([name*="captcha" i]):not([id*="captcha" i])', visible: true },
        { labelText: 'Text of Message', visible: true },
        { labelText: 'Your Message', visible: true },
        { labelText: 'Comments', visible: true },
        { labelText: 'Message', visible: true }
      ]
    }
  ]
};
})();
