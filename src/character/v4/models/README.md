# Rigged dummy override

Drop one rigged humanoid `.glb` here (for example an Unreal mannequin export such as
Sketchfab's `robomax`) and rebuild. `riggedModel.ts` picks it up and retargets the
active-ragdoll joints onto its skeleton. Without a file the molded Hybrid III sculpt is used.

The model must face +Z and name its bones like the Unreal mannequin (`pelvis`, `spine_01`,
`neck_01`, `head`, `upperarm_l`, `lowerarm_l`, `hand_l`, `thigh_l`, `calf_l`, `foot_l`, and
the `_r` side) or like Mixamo. A URL can also be passed at run time with
`lobby_showcase.html?model=<url>`.

Check the model's licence before shipping it.
