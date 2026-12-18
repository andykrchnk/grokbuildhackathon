import { useMemo, useRef, type ReactNode } from 'react';
import { RoundedBox } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';

import { useAssembly, type Part } from '@/entities/assembly';
import { useSimulation } from '@/entities/simulation';

import { gearProfile } from '../lib/gear';

import type { Group } from 'three';

const steel = '#c3cdd8',
    graphite = '#424a56';

function Metal({ color = steel, part }: { color?: string; part: Part }) {

    const selected = useAssembly((state) => state.selected === part);

    return <meshStandardMaterial color={color} metalness={0.73} roughness={0.32} emissive="#337aff" emissiveIntensity={selected ? 0.65 : 0} />;
}

function Piece({ id, children }: { id: Part; children: ReactNode }) {

    const visible = useAssembly((state) => !state.hidden.includes(id));

    return (
        <group
            visible={visible}
            onClick={(event) => {

                if (!visible || event.delta > 4) return;
                event.stopPropagation();
                useAssembly.getState().select(id);
            }}
        >
            {visible && children}
        </group>
    );
}

function Disc({ radius, height, y, color, part, sides = 64 }: { radius: number; height: number; y: number; color?: string; part: Part; sides?: number }) {

    return (
        <mesh castShadow position-y={y}>
            <cylinderGeometry args={[radius, radius, height, sides]} />
            <Metal part={part} color={color} />
        </mesh>
    );
}

function Gear({ small }: { small: boolean }) {

    const wheel = useRef<Group>(null);

    const part = small ? 'pinion' : 'wheel';

    const shaft = small ? 'input' : 'output';

    const color = small ? '#427fff' : steel;

    const lightened = useSimulation((state) => state.iteration >= (small ? 2 : 1));

    const profile = useMemo(() => gearProfile(small ? 16 : 32, lightened), [small, lightened]);

    useFrame(() => {

        if (wheel.current) wheel.current.rotation.y = useSimulation.getState().time * (small ? -2 : 1) + (small ? Math.PI / 16 : 0);
    });

    return (
        <group position-x={small ? 2.1 : -1.05}>
            <Piece id="bearings">
                <Disc part="bearings" radius={0.63} y={0.36} height={0.14} color={graphite} />
                <Disc part="bearings" radius={0.5} y={0.56} height={0.28} />
            </Piece>
            <group ref={wheel}>
                <Piece id={part}>
                    <mesh castShadow rotation-x={-Math.PI / 2} position-y={0.74}>
                        <extrudeGeometry args={[profile, { depth: 0.42, bevelSegments: 2, bevelSize: 0.014, bevelThickness: 0.018, curveSegments: 24 }]} />
                        <Metal part={part} color={color} />
                    </mesh>
                    <Disc part={part} color={color} radius={small ? 0.41 : 0.62} y={1.22} height={0.13} />
                    {[small ? 0.39 : 0.57, small ? 0.82 : 1.79, small ? 0.85 : 1.825].map((r, i) => (
                        <mesh key={r} rotation-x={Math.PI / 2} position-y={i === 0 ? 1.284 : 1.177}>
                            <torusGeometry args={[r, 0.009, 8, 96]} />
                            <Metal part={part} color={graphite} />
                        </mesh>
                    ))}
                </Piece>
                <Piece id={shaft}>
                    <Disc part={shaft} radius={0.31} y={1.31} height={0.08} color={graphite} />
                    <Disc part={shaft} radius={0.235} y={0.97} height={1.32} />
                    <Disc part={shaft} radius={0.215} y={1.64} height={0.03} />
                    <Disc part={shaft} radius={0.107} y={1.657} height={0.008} sides={6} color="#151820" />
                </Piece>
            </group>
        </group>
    );
}

export function Drive() {

    return (
        <>
            <Piece id="plate">
                <RoundedBox receiveShadow args={[7.6, 0.3, 5.25]} radius={0.12} position-y={0.15}>
                    <Metal part="plate" color="#596576" />
                </RoundedBox>
            </Piece>
            <Piece id="bolts">
                {[-3.38, 3.38].flatMap((x) =>
                    [-2.2, 2.2].map((z) => (
                        <group key={x + ',' + z} position={[x, 0, z]}>
                            <Disc part="bolts" radius={0.24} height={0.04} y={0.32} />
                            <Disc part="bolts" radius={0.177} height={0.15} y={0.41} color={graphite} />
                            <Disc part="bolts" radius={0.09} height={0.01} y={0.49} color="#090a0d" sides={6} />
                        </group>
                    )),
                )}
            </Piece>
            <Gear small={false} />
            <Gear small />
        </>
    );
}
