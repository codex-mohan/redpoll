# Recorded fixture runs

These exports came from Redpoll's local fixture runtime over HTTP. They contain synthetic shipment responses. Run IDs, event timestamps, and timings vary when replayed.

| File                           | What to verify                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| [breaking.json](breaking.json) | Legacy passes before and fails after. Compatibility check passes both times. The receipt includes the exact source line. |
| [additive.json](additive.json) | Both consumer checks pass across both versions.                                                                          |
| [stopped.json](stopped.json)   | The run stops during the delayed response and has no issue.                                                              |

Reproduce the cases through the local dashboard or CLI. See [JUDGE.md](../JUDGE.md) for the full scenario matrix. These fixtures are separate from the official Agentware Trap Pack.
