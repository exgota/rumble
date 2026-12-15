# Bell Exchange street furniture and opening cover

The survey places the north opening inside Lantern Gate, the west on the grade, the east inside the cannery and the south in the studio stair court. The existing cores determine collision and sightlines. The new module wraps all four sides of each core, including the 32 smaller flank blocks. It does not move doors, stairs, pads, rails or street grades.

| Opening | Main installation | Flanks |
| --- | --- | --- |
| North | Flower boxes, news racks, brass framing and striped canvas | Market directories and planters |
| West | Stepped cedar café decks, bench seating, tables and planter lamps | Café menus and planters |
| East | Ribbed iron canopy, glazed waiting bays and coffee counter | Muni boards and planters |
| South | Trellised planters and vented service cabinets | SoMa boards and planters |

## Placement and support

Coordinates are survey metres. Each local +Z face points outward. The mounting datum is the midpoint of its back edge. Cover dimensions mirror the half-open ranges in city_streets.ts. If those ranges change, update the wrapping dimensions at the same time. Keep the structural cover call before the wrapper.

Every new detail uses 1/15 m cells and copy-on-write storage. Repeated installations share the same decoded volume. An installation groups nearby pieces into one renderer row, including the two sides of a stoop and the panels of a shelter. The tradeoff is more empty cells in the dense heap and a larger copy on the first edit. Ground furniture and kiosks cull at 45–48 m, tree guards at 48 m and storefront shades at 75 m. Beyond that range the coarse cores remain visible. Fine details have no separate player collision.

## Checks

The decoded stream contains 101 new placements of 49 templates, 9,522,753 bytes of dense cells. The whole fine layer uses 67 templates for 127 placements and 18,857,617 bytes. Stream verification found zero unsupported fine cells. The closest added fine-cell centres were 3.41 m from the tram path, 2.63 m from the cab path and 1.43 m from a spawn-pad centre. These are horizontal point-to-path distances, not swept vehicle tests.

The visual audit covers the lobby, district proof views and close-ups of all four openings. It does not certify every camera position. The studio stair masks part of the south installation, and the opaque structural cores behind the east panes prevent a through-view.

## GPU timing

Compared the two original stream files from 9261d54 with the regenerated files in the same WebGPU renderer. Both scenes used the six v6 camera poses and fixed preset resolutions. After 40 warm-up frames per scene, the paired measurement alternated four-frame batches and reversed their order each batch. The table gives the difference between two 96-frame GPU medians in milliseconds.

| Preset | Lantern alley | Painted Ladies | Studio | Bell | Quay | Aerial |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop ultra | +0.404 | +0.378 | +0.371 | +0.127 | +0.095 | +0.015 |
| Laptop high | +0.053 | +0.042 | +0.168 | +0.008 | +0.067 | -0.044 |

The separate v6 runs overlapped other GPU work and showed up to +5.32 ms. Alternating entire runs still gave up to +4.68 ms in the median of three pairs. The shorter alternation limits changes in background load between measurements. The 1 ms target held for the interleaved medians only. The v6 stress scene with 200 extra test instances reported 12 excess entity rows. The 19 integrated district cameras had no excess rows.

TypeScript, the production build, stream verification, 38/38 COW checks and the final 49/49 integrated checks passed. A concurrent run had missed the solo transition deadline. The standalone rerun measured 402.8 ms. All 16 pads were clear, and 0 of 2,592 opening rays passed through. The proof color measurement returned 0.000% saturated blue/cyan/violet highlights across 58 captures. No browser errors or native pointer-lock calls were recorded.
