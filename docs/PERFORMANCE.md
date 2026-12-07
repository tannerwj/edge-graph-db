# Performance and operating limits

Edge Graph fits tenant-scoped dependency inventories, ownership directories and other applications with a known traversal pattern. Each graph has one owner. Size the busiest graph using your actual reader locations, write rate, edge fan-out and response sizes.

## Dependency inventory benchmark

A synthetic deployment inventory held 30,020 vertices and 172,032 edges in one hosted SQLite Durable Object. A US Mountain client reached Cloudflare through Los Angeles. It offered 100 logical operations per second for ten minutes. All 60,000 completed with their expected results and zero missed starts. Latencies below include time from scheduled dispatch. Each write also performed a separate authenticated read-back.

| Operation | Completed | p50 | p95 | p99 |
| --- | ---: | ---: | ---: | ---: |
| Two-hop recall returning 72 services | 30,000 | 78 ms | 149 ms | 327 ms |
| Ordered 100-edge hub page | 28,800 | 80 ms | 152 ms | 316 ms |
| Commit and verify | 1,200 | 174 ms | 292 ms | 530 ms |

In separate short pulses against that graph, three regional clients together completed 2,700 of 2,700 offered requests at 90/s. Hub and recall queries had p95s of 72 ms from Los Angeles, 557 ms from Paris and 548 ms from Tokyo. At 270/s the generators dispatched 8,098 of 8,100 offered requests. These measurements do not establish sustained capacity at that rate.

A shorter regional endurance trial verified 1,200 samples and one complete archive. All three regions reported the first 30 minutes. One subsequent North American five-minute window lost its measurements, leaving 60 planned checks without a recorded outcome. Continuous 24-hour operation and a clean install by an independent operator in a second account remain unverified.

## Recovery

In one hosted rehearsal, downloading the private archive, restoring the fleet into a separate namespace and verifying a scoped client query took 376 seconds through Los Angeles. The restored content digest matched, and the recovery client peaked at about 170 MiB RSS. The restore wrote 986,560 SQLite rows. Check your plan's write allowance when setting a recovery objective. [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)

The workload model, load driver and recovery drill are available in [deployment inventory fixtures](../research/recall/model.mjs), [mixed query and write workload](../research/release/sustained.mjs) and [interrupted restore verification](../research/release/restore-boundary.mjs).
