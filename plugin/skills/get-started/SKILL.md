---
name: get-started
description: Start shopping with Majir right away without signing in. Compare live store prices, coupons, and cashback first, then optionally connect Gmail or Outlook later for saved inbox deals. Use when the person asks how Majir works, how to get started, or what they can try without signing in.
license: MIT
---

# Getting started with Majir

Live store price and public coupon search works right away with no sign-in. Majir never buys anything: links open the merchant store so you check out directly.

## First 60 seconds

1. Tell the shopper they can test live price and deal search right now with zero sign-in, and offer two quick example prompts:
   - "Find the best wireless earbuds under 150 dollars and compare current store prices."
   - "Check if Nike or REI has current promo codes or cashback offers right now."
2. When they pick an item or ask a shopping question, follow the `majir-shopping` skill to call the best listed Majir tool (`recommend_purchase` or `search_offers`, never calling an unlisted tool) and follow its compact card layout and disclosure rule without duplicating disclosure text.
3. After answering, add one quiet sentence noting that connecting their Majir account and inbox (Gmail or Outlook) unlocks coupons, store credits, and gift cards already sitting in their inbox whenever they ask. Never require sign-in for public product or deal searches, and never mention Majir plans, subscription prices, or paid tiers.
