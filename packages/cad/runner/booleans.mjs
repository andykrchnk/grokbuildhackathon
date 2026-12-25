// Loaded by run.mjs inside the CAD sandbox.

const BUILDERS = ['BRepAlgoAPI_Fuse', 'BRepAlgoAPI_Cut', 'BRepAlgoAPI_Common'];

/** What changes the result of a builder: its shapes, its settings and SimplifyResult(). */
const CHANGES = /^(Set|Clear$|Simplify)/;

function methodsOf(prototype) {
    const names = new Set();
    for (let owner = prototype; owner && owner !== Object.prototype; owner = Object.getPrototypeOf(owner))
        for (const name of Object.getOwnPropertyNames(owner)) if (name !== 'constructor') names.add(name);
    return [...names];
}

/**
 * OpenCascade computes a boolean as soon as its builder gets two shapes. Replicad then calls Build(), which computes
 * the same once more and takes a third of the time of a detailed design. Here that call finds the finished result.
 * After any change, such as the glue option of replicad, Build() computes again as before.
 */
export function computeOnce(oc) {
    for (const name of BUILDERS) {
        const Native = oc[name];
        const changes = methodsOf(Native.prototype).filter((method) => CHANGES.test(method));
        oc[name] = new Proxy(Native, {
            construct(_, shapes) {
                // The native builder itself, so that delete(), HasErrors() and thrown errors stay what they are.
                const builder = new Native(...shapes);
                // Without its two shapes it has not computed anything yet.
                if (shapes.length !== 2) return builder;
                let isFinished = true;
                for (const method of changes)
                    builder[method] = (...args) => {
                        isFinished = false;
                        return Native.prototype[method].apply(builder, args);
                    };
                builder.Build = (...args) => (isFinished ? undefined : Native.prototype.Build.apply(builder, args));
                return builder;
            },
        });
    }
}
