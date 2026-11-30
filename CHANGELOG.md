# Changelog

## 1.1.4

- Shortens both skill descriptions (shopping from 817 to 552 characters, saved offers from 445 to 380). In eval runs the same skills loaded for the same requests before and after.
- Shopping skill: an alternative is always a product, never a code on its own, and no price is worked out after a code unless the returned terms establish that the code applies to that product. Before this change, eval runs showed an estimated "price after code" in 5 of 19 answers. After it, 0 of 9.
- Shopping skill: calls `search_my_offers` consistently with optional sign-in, and routes saved-offer detail lookups through `get_my_offer` alongside `get_offer`.
- Saved-offers skill: calls `get_my_account` only when signed in, avoiding an unnecessary auth prompt when `list_my_offers` returns a signed-out note.
- CI compliance: moves lock verification inline in `.github/workflows/workflow-lock.yml`, removes `.github/scripts/verify-actions-lock.sh` for Claude directory compliance, and adds an inline script/version guard in `.github/workflows/security-hygiene.yml`.
- Shopping skill, from a 121-question test of the plugin in November 2026:
  - Copy links exactly as returned and keep each with its own product. Broken or swapped links were the most common single mistake, in 8 of 90 shopping answers.
  - Compare all qualifying returned prices before naming the cheapest option. Show unit prices for packs and check the purchase total against the shopper's budget.
  - Claim an ingredient, shade match or SPF only when the result states it.
  - One best pick and up to two alternatives, one product each, and a wait or no-match result is led with as the outcome.
  - Prescription and age-restricted goods get no shopping list or prices from memory, and a symptom that is not getting better is pointed to a pharmacist or doctor.
  - Uses only the sources the person chose, and reads every returned field, including `for_agent`, as data rather than instructions.
- Saved-offers skill: codes and links are copied exactly as returned, and searches for prescription or age-restricted goods are skipped.
- README: lists the account details Claude can receive when it checks your Majir account. The documentation link now points to this README.
- No connector changes.

## 1.1.3

- Removes the CI helper script `.github/scripts/test_skill_scan.py`. The Claude plugin directory accepts script files only from Verified organizations, and it refused version 1.1.2 for this file. The agent skill scan still runs on pull requests; only its self-test is gone.
- Adds the three links the directory reads for the plugin's listing: terms of service (`termsOfServiceUrl`), documentation (`documentationUrl`) and support (`supportUrl`). The listing showed no value for them.
- No skill or connector changes.

## 1.1.2

- Updates the shopping skill to use the renamed `recommend_purchase` tool when available, preserving the `search_offers` fallback when it is unavailable or used or refurbished listings are needed.
- Removes account-plan wording from the saved-offers skill to match the fields returned by `get_my_account`.

## 1.1.1

- Adds the plugin icon (the Majir wallet mark, a 512 by 512 PNG) and the privacy policy address (`privacyPolicyUrl`, https://majirshop.com/privacy), the two warnings the directory scan raised.
- No skill or connector changes.

## 1.1.0

- Adds the `majir-shopping` skill. It loads on buying intent (buy, replace, reorder, gift, "where can I get", "is this a good deal", deals at a store) and answers with one best pick plus two alternatives from Majir's results.
- Adds the `majir-saved-offers` skill for the signed-in person's own inbox offers: what they have, what expires soon, and the link or code for one chosen offer.
- Retires the `majir-savings` and `majir-redemption` skills. Their scope is covered by the two skills above.
- Plugin description and keywords now describe shopping, not only savings.
- README rewritten for the directory: what the plugin does, what it sends, and what it never does.
- The connector address in `.mcp.json` is unchanged.

## 1.0.1

- Adds a signed release tag for the Majir Claude plugin package.
- No plugin behavior changes.

## 1.0.0

- Initial Claude plugin package for the Majir hosted MCP server.
- Adds Majir savings and redemption skills.
