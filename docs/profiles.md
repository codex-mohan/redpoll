# Integration profiles

Profiles describe a controlled GET integration with a previous release and a current release. Start with [the shipment example](../examples/shipment.profile.json).

| Key                                   | Meaning                                                               |
| ------------------------------------- | --------------------------------------------------------------------- |
| `name`                                | Name shown in the report                                              |
| `operation`                           | Exact OpenAPI path template for the GET operation                     |
| `previous.spec`, `current.spec`       | JSON OpenAPI documents for each release                               |
| `previous.request`, `current.request` | Actual fixture or staging probe URLs                                  |
| `checks[].name`                       | Unique name for an assertion                                          |
| `checks[].fields`                     | Ordered top-level fields. The first present field supplies the value. |
| `checks[].equals`                     | Expected string, number, boolean or null                              |

## Interpret the result

| Outcome        | Rule                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| Break verified | A check passed previously, fails now, and its previously used field was removed from both the schema and response. |
| No break       | All checks pass on both releases.                                                                                  |
| Inconclusive   | A baseline failed or a current failure could not be tied to a removed field.                                       |

HTTP and parse errors exit with status 2 and an explanation. Profile reports include field names and assertion outcomes. Checked payload values stay out of these reports.

The profile reader handles JSON OpenAPI `GET` responses with a `200` status and an `application/json` object schema. A response schema may refer to a local entry in `components.schemas`. The checker compares top-level field additions and removals. The watcher triggers on those field names, so changes to nested structures, types, enums or payload values alone are outside its scope.

Use HTTPS outside loopback. Within each release, its spec and probe must share an origin. Create profiles from trusted URLs for read-only operations. The client rejects redirects, limits each response to 1 MiB and sets a six-second per-request deadline. Profile mode currently uses unauthenticated endpoints.
