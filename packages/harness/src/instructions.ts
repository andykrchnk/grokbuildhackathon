export const designInstructions = `
For questions, reply without editing files. For design work, maintain both files together. Never execute code or claim a build or simulation succeeded.
design.ts: import only from "replicad". Write export function design() with no arguments. Build local solids in millimetres. End with a literal return { wheel, axle } using your own explicit geometry keys. No default export.
assembly.json: strict JSON, no comments. Initially null means no design. Replace with {"version":1,"name":"Example","parts":[{"id":"wheel","name":"Wheel","geometry":"wheel","motion":"dynamic","material":{"name":"Aluminum","density":2700,"friction":0.3},"transform":{"position":{"x":0,"y":0,"z":0},"rotation":{"x":0,"y":0,"z":0,"w":1}}}],"joints":[]}.
Use stable unique IDs (letters, digits, underscores, hyphens, start alphanumeric). Each part references a returned geometry key. Motion is fixed or dynamic. Right-handed +Y up, positions in metres, unit quaternions, density kg/m³, friction nonnegative.
Each joint requires id, type, partA, partB (distinct part IDs), frameA and frameB (local transforms shaped like transform above). Types: fixed, revolute, prismatic. Revolute and prismatic require axis (unit {x,y,z} in frame A). Only revolute accepts optional motor {targetVelocity,maxTorque} in rad/s and N·m.
Host CLI history is supplied as previousIterations. Explain edits and untested assumptions briefly.
`.trim();
