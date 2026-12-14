# Movement and HUD evidence

Use [Pathfinder](pathfinder.mp4) for screen timing and [wall jump](wall_jump.mp4) for approach and redirection. Both are edited 60 fps recordings. Their input timing, network latency, camera settings and world scale are uncontrolled.

## Published mechanics

| Question | Evidence and limit |
|---|---|
| Walk and sprint | [Valve HL2 player defaults](https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/server/hl2/hl2_player.cpp) give walk 150, normal 190 and sprint 320 Source units/s. These are HL2 values only. No verified Apex base speeds recovered. |
| Ground friction and downhill boost | [Valve movement code](https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/shared/gamemovement.cpp), Friction, reduces ground speed by max(speed, stop speed) × friction × frame time in the ordinary ground case. Apex downhill impulse, slide friction, reset interval and slope curve remain unknown. |
| Air steering | Valve’s [default air cap](https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/shared/gamemovement.h) is 30 units/s. AirAccelerate limits the added component along the desired direction using the capped wish speed minus the existing projection. Acceleration uses the uncapped wish speed. A sideways turn can add velocity even when total speed exceeds 30. |
| Lurch and wall kick | [Respawn’s Evolution notes](https://forums.ea.com/blog/apex-legends-game-info-hub-en/evolution-collection-event-patch-notes/9464059) distinguish rapid directional commands after jumping from wall-bounce redirects. This historical design discussion establishes no millisecond window, coyote time or wall-kick velocity. |
| Grapple | [Season 7 notes](https://forums.ea.com/blog/apex-legends-game-info-hub-en/season-7-ascension-patch-notes/9462737) raised the grapple-end speed threshold from 300 to 500 units/s and capped travel accounting at 5 s for cooldown. Neither value defines pull speed or tension. Current rope parameters and dynamic FOV spring constants remain unverified. |

## What the clips show

- Wall jump, 0–6.2 s. The approach drops low, the view rises toward the metal panel, then clears its edge. The creator overlays keyboard state and describes releasing sprint and crouch before jumping on contact. At 10.8–15.4 s the wall runs close along the right and the view turns into it. Compare the interrupted climb at 16.9–18.5 s labeled as a mantle. Narration and music obscure foot contacts. No clean downhill slide-hop measurement.
- Pathfinder, 11–16 s. The view pitches from ground level toward a high target, the arm and line enter from the left, and terrain sweeps back under the player. The center remains usable through the swing. The compass scrolls horizontally inside a fixed band. The minimap frame, squad and ammo panels stay near their corners while the held model swings. Cuts around 11 and 20 s invalidate any continuous velocity estimate.
- At 16,900 ms the target is centered. The mix rises from about −37 to −19 dBFS RMS in the 16,940–16,960 ms window. By 16,956 ms a flash fills the center. At 17,067 ms the held model has kicked high to the right. A damage number is visible by 17,122 ms and elimination text by 17,178 ms. The loud crack gives way to a short bright electronic ring. The mixed audio does not separate a hit tick from the elimination cue. These are sampled display times, not server latency.
- For Rumble, keep the aim point and HUD anchors stable. Put most inertia in the held model, let the world move quickly underneath, and leave the center clear when feedback arrives. Test the same wall approach with and without sideways input. Record exit direction, speed and whether it becomes a mantle before tuning FOV.
