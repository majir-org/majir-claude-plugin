# Majir Claude plugin

The plugin lives in [`plugin/`](plugin/). Its README covers what it does, what it sends and how to connect.

To report a security issue, see [SECURITY.md](SECURITY.md).

## Agent and developer feedback

AI hosts and integrations can send machine-readable, real-time feedback to `POST https://mcp.majir.shop/feedback`. For plugin skill bugs or integration defects, open the [agent and developer feedback form](https://github.com/majir-org/majir-claude-plugin/issues/new?template=agent-feedback.yml) on GitHub.

- Request format: `POST https://mcp.majir.shop/feedback` with `Content-Type: application/json` and a 1 KB max payload.
- Fields: `{ client, category, summary, tool?, merchant?, offer_id?, expected? }` (`client`, `category`, and `summary` are required).
- Categories: `missing_merchant`, `wrong_product`, `bad_coupon`, `auth_friction`, `schema_confusion`, `feature_request`, `other`.

**Never send personal emails, phone numbers, account tokens, order details, or private chat transcripts.**
