export const PRIVACY = `# Privacy Policy

**Last updated:** {{LAST_UPDATED}}

This Privacy Policy explains how {{OPERATOR_NAME}} ("**we**", "**us**" or "**our**") collects, uses, and shares personal information when you use Vettan (the "**Service**"). We are responsible for this information as its data controller.

Vettan is a free, non-commercial demonstration project run by one person. We keep what we collect to a minimum, and we try to describe all of it precisely here.

## Key points

- We collect your **name and email address**, the **questions you ask**, the **answers you receive**, and limited **technical and usage data**.
- To answer a question, we send it to **OpenAI** (AI models) and send search terms derived from it to **Tavily** (web search). If you ask for an **evidence map**, Tavily also fetches the answer's source pages, we look up any research papers among them in **Europe PMC** and **PubMed Central** (public research databases), and OpenAI checks the answer against them. OpenAI doesn't train on data sent through its API and keeps it for up to 30 days for abuse monitoring. Tavily handles search terms and page addresses under its own privacy policy.
- **Only if you allow it**, we record which features you use, such as opening a chat or downloading audio, linked to a coded ID. **Never your questions or answers.** You can turn this off anytime in **Settings**.
- We **don't sell** your information, **don't show ads**, **don't use analytics or advertising cookies**, and **don't train AI models** on your content.
- You can **delete any conversation, or your whole account, yourself** from the app. Deleting your account erases your conversations immediately.
- Vettan is for people aged **{{MIN_AGE}} and over**.

## 1. Scope

This policy applies to the Vettan website and app, including the landing page, sign-up and sign-in, the research assistant, evidence maps, conversation history, and text-to-speech.

It does not cover the third-party websites that answers cite or link to. Those sites have their own privacy policies.

## 2. Information we collect

### Information you give us

- **Account information.** Your name, email address, and password when you sign up. Passwords are handled by our authentication provider, Supabase, which stores them only in hashed form. We never see your password.
- **Questions and conversations.** The questions you ask and follow-ups you send, plus the conversation titles and favorites you set.
- **Text for audio.** The text you ask us to read aloud.
- **Messages to us.** If you email us, the contents of your message and your email address.

### Information created when you use the Service

- **Answers.** The reports and answers generated for you, with the sources cited (titles and website addresses). For answers that ran their own web search, we also keep the excerpts from those pages that the answer was written from, up to about 400 words from each.
- **Evidence maps.** If you ask for an evidence map of an answer: the map's title and groups, the steps of the answer, the source sentences quoted for each step, how well the sources support each step and why, notes on gaps or disagreements in the sources, steps that were left out and why, which source pages could be read, and what kind of source each one is (for example a research paper, its journal and year, and whether it was retracted). Each map also keeps how it was built: which AI models built and checked it, how long it took, how many tokens it used, and its estimated cost. These details are stored with the map in your conversation, so unlike service performance records they are linked to your account. If a map can't be built, we keep only a short code saying why, never any text.
- **Daily usage records.** For each day you use the Service: how many research questions (each evidence map that's built counts as one), follow-ups, and audio characters you used, and an estimate of the cost. We use these only to enforce daily limits, not for analytics.
- **Answer ratings.** If you give an answer a thumbs up or down, we store the rating with your account, the conversation and answer it belongs to, and whether it was a follow-up. Never any text.
- **Service performance records.** For each question and follow-up, and each one our limits or screening turned away: how long each step took, how many searches and sources were used, whether it worked or where it failed, and an estimated cost. They never include your question, the answer, the sources, or your email address. They aren't linked to you unless you've allowed product analytics, in which case they carry the coded ID described below.
- **Product usage data, only if you allow it.** Which features you use: the pages you open in Vettan, signing in and out, asking a question (and whether you typed it, picked a suggestion or spoke it), opening, renaming, favoriting or deleting a conversation, opening the sources or a source, creating or downloading audio, and searching your history. Each record holds the action, a few fixed details such as a count, and the time. Never your questions, answers, conversation titles, what you searched for, or source addresses.
- **Coded ID.** Product usage data is linked to a coded ID: a code made from your account ID with a secret key. It doesn't show who you are on its own, but because we hold the key it still counts as personal data.
- **Visit ID.** Records sent from your browser also carry a visit ID, a random code made for a single visit so that visit's actions can be grouped. It's held only in the page's memory, never stored on your device, and is kept only inside those usage records.
- **Your analytics choice.** Whether you allowed product analytics, when and where you decided (at sign-up, when the app asked, or in Settings), and which version of the wording you saw. If you turn it off, we also keep a record of the deletion of your linked history until it's finished.
- **Moderation results.** When our automated screening flags content, our server logs record the category of the flag (for example, "violence") and a shortened account identifier. We never log the flagged text. Some categories, such as self-harm, can reveal sensitive information, so these records are kept only as long as our server logs and used only to operate and protect the Service.
- **Audio.** Audio is generated when you ask for it and sent straight to your browser. **We do not store audio files.**

### Information collected automatically

- **Log data.** Like most web services, our servers and hosting providers keep logs to run the Service and fix problems. These logs can include your IP address, browser type, the time and address of each request, and your account ID. They are kept for a short period (see [Retention](#7-how-long-we-keep-information)).
- **Error reports.** When something breaks in the app or on our servers, an error report is sent to our error-tracking provider, Sentry. A report contains the type of error and where in our code it happened, the page or server address involved (without any search parameters), your browser and device type, and a scrambled (one-way hashed) version of your account ID so we can tell how many people an error affects. Error reports **never** include your questions, answers, conversation titles, email address, IP address, cookies, or sign-in tokens. We also send a small sample of timing data (how long pages and requests took) with the same limits.
- **Authentication events.** Supabase records sign-in, sign-up, and password-reset events, including the IP address and time, for security.
- **Cookies and browser storage.** See [Cookies and browser storage](#9-cookies-and-browser-storage).

We do not collect payment information, precise location, contacts, or information from social networks. We do not buy information about you from others.

## 3. How we use information

We use personal information to:

- **Provide the Service.** Create and secure your account, answer your questions, build the evidence maps you ask for, keep your conversation history so you can return to it and ask follow-ups, and generate audio.
- **Reuse your own earlier answers.** If you ask a question you've asked before, we may show your saved answer instead of researching it again. Saved answers are only ever reused for the account that created them.
- **Enforce limits and prevent abuse.** Apply rate limits and daily usage limits, detect automated or abusive use, and keep costs under control.
- **Keep the Service safe.** Screen questions, answers, and audio text for violations of our [Usage Policy](/usage-policy).
- **Maintain and improve reliability.** Diagnose errors, monitor performance and costs, and fix bugs.
- **Understand how Vettan is used, if you allow it.** See which features are used and where people get stuck, so we can improve the Service.
- **Communicate with you.** Send emails needed for your account, such as sign-up confirmation and password resets, and reply when you contact us. We don't send marketing emails.
- **Meet legal obligations** and protect our rights and the rights and safety of others.

**What we don't do:**

- We **don't sell or rent** personal information, and we don't "share" it for cross-context behavioral advertising.
- We **don't use your content to train AI models**, and OpenAI doesn't use API data for training. Tavily receives only search terms (or your question, if we can't generate them) and the addresses of source pages, never your account details, and may use them to improve its search service under its own privacy policy.
- We **don't use your information for advertising** or build advertising profiles.

### Legal bases (for users in the EEA, UK, and similar jurisdictions)

| Purpose | Legal basis |
|---|---|
| Providing your account, answers, evidence maps, history, and audio | Performance of our contract with you (the [Terms](/terms)) |
| Rate limits, usage limits, abuse prevention, content screening, security, and debugging | Our legitimate interests in keeping the Service safe, available, and affordable to run |
| Service performance records | Our legitimate interests in keeping the Service reliable and its costs under control |
| Product usage data linked to your coded ID | Your consent, which you can withdraw at any time in Settings |
| Answer ratings | Our legitimate interests in improving the quality of answers |
| Your analytics choice, and deleting your linked history when you withdraw | Legal obligation |
| Account emails and replies to your messages | Performance of our contract, and our legitimate interests |
| Complying with the law and responding to lawful requests | Legal obligation |

## 4. How AI and search providers process your content

Answering a question requires sending some of your content to third-party providers. Here is exactly what is sent:

- **OpenAI** receives your question; for follow-ups, recent messages from the same conversation; and excerpts from the web pages selected as sources. It uses them to plan searches and write the answer. If you ask for an **evidence map**, OpenAI also receives your question, the answer, and the text of the answer's source pages (up to about 8,000 words from each, or the saved excerpt if a page can't be fetched), and uses them to build the map and check each step against its sources. OpenAI also receives your questions, generated answers, evidence maps, and audio text for **automated content screening**, and the text you ask to hear for **text-to-speech**.
- **Tavily** receives the **search terms** we generate from your question (or, if that step fails, the question itself) and returns web search results. If you ask for an evidence map, Tavily also receives the **web addresses of the answer's sources** and returns the text of those pages. That request doesn't include your question. Tavily never receives your email address or account details.
- **Europe PMC**, a public database of life science research run by EMBL-EBI in the United Kingdom, receives the **identifiers of research papers** among an answer's sources (such as a DOI or PubMed number) when you ask for an evidence map. It returns what each paper is, whether it was retracted, and its abstract. If a paper is open access, we download its text from **PubMed Central**, the US National Library of Medicine's archive, which keeps public copies on Amazon Web Services; that request carries only the paper's number. If that copy isn't available, we ask Europe PMC for the text. Our server makes these requests, and they don't include your question, email address, or account details.

Under OpenAI's API data policy, data sent through the API **is not used to train OpenAI's models**, and OpenAI may keep it for **up to 30 days** to monitor for abuse, unless the law requires longer. Tavily processes search terms and page addresses under [its privacy policy](https://tavily.com/privacy) and may use them to improve its search service. Tavily never receives your email address or account details, so it can't link them to your Vettan account. Even so, avoid putting personal information in your questions. We do not send your email address or name to OpenAI or Tavily.

## 5. Service providers

We use the following providers to run the Service. They process personal information on our behalf and only for the purposes described here.

| Provider | What it does for us | Information involved | Location |
|---|---|---|---|
| [Supabase](https://supabase.com/privacy) | Database, user accounts, authentication emails | Name, email, conversations, saved source excerpts, evidence maps, usage records, answer ratings, analytics records, authentication events | United States or another region selected for our account |
| [Render](https://render.com/privacy) | Hosts the backend that runs research | Requests, log data | United States or another region selected for our account |
| [Vercel](https://vercel.com/legal/privacy-policy) | Hosts the website | Requests, log data | Global edge network |
| [OpenAI](https://openai.com/policies/privacy-policy) | AI models, content screening, text-to-speech | Questions, conversation context, source excerpts and page text, answers, evidence maps, audio text | United States |
| [Tavily](https://tavily.com/privacy) | Web search | Search terms derived from your questions, and the addresses of source pages for evidence maps | United States |
| [Sentry](https://sentry.io/privacy/) | Error and performance monitoring | Error reports and timing data: error type and code location, page or server address, browser and device type, hashed account ID. Never questions, answers, emails, IP addresses or cookies | United States |

## 6. When we share information

We share personal information only:

- **With the service providers** listed above, to run the Service;
- **When the law requires it**, for example in response to a valid legal process, and only to the extent required;
- **To protect people and the Service**: to prevent fraud or abuse, protect the safety of any person, or enforce our [Terms](/terms);
- **If the project changes hands**: if Vettan is transferred to someone else, your information may move with it, and this policy (or one at least as protective) will continue to apply. We will tell you before that happens;
- **With your consent** or at your direction.

## 7. How long we keep information

| Information | How long we keep it |
|---|---|
| Account information | Until you delete your account |
| Conversations and answers, including saved source excerpts and evidence maps | Until you delete the conversation or your account. Deletion removes them from our database immediately |
| Daily usage records | 90 days. Deleted sooner with your account |
| Answer ratings | Until you delete the conversation or your account |
| Service performance records | 90 days. Records linked to your coded ID are deleted sooner if you turn off product analytics or delete your account |
| Product usage data | 90 days. Deleted sooner if you turn off product analytics or delete your account |
| Your analytics choice | While your account exists, so we can show what you chose and don't ask again. Deleted with your account |
| Records of analytics clean-up runs and of admin access to analytics | 1 year. They contain nothing about you |
| Aggregate daily totals (not linked to any person) | Indefinitely, to manage the Service's costs |
| Server logs | About {{LOG_RETENTION_DAYS}} days, after which our hosting provider deletes them |
| Error reports | Up to {{ERROR_REPORT_RETENTION_DAYS}} days, after which Sentry deletes them |
| Database backups | If our database provider keeps backups, deleted data can remain in them for up to 7 days before they are overwritten |
| Data held by OpenAI for abuse monitoring | Up to 30 days, under OpenAI's API data policy |
| Emails you send us | As long as needed to deal with your request, then deleted |

If the Service shuts down, we will delete personal information after the notice period described in the [Terms](/terms#12-availability-and-discontinuation). We may keep information for longer only if the law requires it, or to resolve a dispute or deal with abuse.

## 8. Your rights and choices

### Things you can do yourself, at any time

- **See your data.** Your conversation history is available in the app.
- **Correct your details.** Change your name or email address in **Settings**.
- **Edit or delete a conversation.** Rename, favorite, or delete any conversation from the sidebar.
- **Turn product analytics on or off.** You choose at sign-up or when the app first asks, and can change it anytime in **Settings**. Turning off product analytics stops new linked analytics immediately. We delete linked usage history as soon as possible. If a temporary technical issue prevents immediate completion, we keep linked analytics off, continue retrying securely, and show a notice in Vettan the next time you use it when deletion is complete.
- **Use Global Privacy Control.** If your browser sends a Global Privacy Control signal, we don't record product usage data from it, even if you've allowed product analytics.
- **Delete your account.** Go to **Settings → Delete account**. This permanently deletes your account. Your chats are deleted immediately. If we cannot immediately finish deleting linked usage data, your account remains disabled while we complete that work. We will not restore access during this process.

Records that were never linked to a coded ID, such as system totals, can't be matched to you, so we can't delete them individually. They're removed under our 90-day retention period.

### Rights you can exercise by contacting us

Depending on where you live (for example, under the GDPR in the EEA, the UK GDPR, the California Consumer Privacy Act, or India's Digital Personal Data Protection Act), you may have the right to:

- **access** the personal information we hold about you and receive a copy, including in a portable format;
- **correct** information that is inaccurate;
- **delete** your information;
- **object to** or **restrict** certain processing, including processing based on our legitimate interests;
- **withdraw consent**, where we rely on it;
- **not be treated differently** for exercising your rights; and
- **appoint someone** to act on your behalf, where the law allows.

To make a request, email {{CONTACT_EMAIL}} from the address linked to your account. We may need to confirm your identity first. We will respond within one month, or sooner if the law requires.

**Automated decisions.** Our content screening decides automatically whether a request can be answered. It has no legal or similarly significant effect on you, but if you think a decision was wrong, you can contact us and we will review it.

**Complaints.** If you are unhappy with how we handle your information, please contact us first so we can try to fix it. You also have the right to complain to the data protection authority where you live or work.

## 9. Cookies and browser storage

We use only the storage listed below, all of which the Service needs to work. **We don't use analytics, advertising, or cross-site tracking cookies.** Product analytics stores nothing on your device: the visit ID exists only in the page's memory, and you make that choice in the app, not through a cookie banner.

| Name | Type | Purpose | Duration |
|---|---|---|---|
| \`sb-…-auth-token\` | Cookie (strictly necessary) | Keeps you signed in securely | Until you sign out, or up to 400 days |
| \`sb-…-auth-token-code-verifier\` | Cookie (strictly necessary) | Completes sign-up confirmation and password-reset links securely | Until the link is used |
| \`sidebarExpanded\` | Local storage (functional) | Remembers whether the sidebar is open | Until you clear your browser storage |
| \`vettan:pendingQuestion\` | Local storage (functional) | Keeps a question you asked on the home page before signing in, so it's ready once you're in | Until it's used or you sign out, and at most 24 hours |
| \`evidenceMapNewSeen\` | Local storage (functional) | Remembers that you've had an evidence map, so the "New" tag goes away | Until you clear your browser storage |
| \`evidenceMapIntroClosed\` | Local storage (functional) | Remembers that you closed the evidence map introduction | Until you clear your browser storage |
| \`vettan:draftQuestion\` | Session storage (functional) | Keeps what you've typed in the home page's question box if the page reloads | Until you clear it, sign out, or close the tab |

Our website fonts are served from our own domain, so loading a page does not send your information to a font provider.

## 10. Security

We take reasonable technical and organizational measures to protect personal information, including:

- encrypting all connections to the Service with HTTPS (TLS);
- enforcing access controls in the database so that each account can only read its own conversations, and testing that isolation automatically;
- relying on Supabase to store passwords only in hashed form;
- linking product usage data only through a coded ID, made with a secret key that isn't stored in the database;
- limiting access to production systems and keys to the operator.

No online service can be completely secure. Please use a unique password, and don't put sensitive personal information (such as health, financial, or identity details) into your questions. If we become aware of a breach that affects your personal information, we will notify you and the relevant authorities where the law requires.

## 11. International transfers

We and our providers may process personal information in countries other than the one where you live, including the United States. These countries may have different data protection laws from yours. We use well-established providers that publish their own privacy and security commitments, linked in [Service providers](#5-service-providers).

## 12. Children

Vettan is not intended for anyone under {{MIN_AGE}}, and we do not knowingly collect personal information from them. If you believe someone under {{MIN_AGE}} has created an account, contact us at {{CONTACT_EMAIL}} and we will delete it.

## 13. Changes to this policy

We may update this policy as the Service or the law changes. When we do, we will update the "Last updated" date above. If the changes are material, for example a new type of data or a new provider that receives your content, we will tell you in advance by email or in the Service.

## 14. Contact

For questions about this policy or your personal information, contact {{OPERATOR_NAME}} at {{CONTACT_EMAIL}}.
`
