// Production settings of the Railway project. Railway does not read this file during a deploy:
// `railway config plan` shows what differs and `railway config apply` changes production.
// Leaving a resource out deletes it, so the volume with the experiments has to stay listed.
import { defineRailway, project, service, volume } from 'railway/iac';

export default defineRailway(() => {

    const data = volume('web-volume', { region: 'ams', sizeMB: 500 });

    // Railway finds the Dockerfile by itself. It does not store a builder named here, so naming one
    // would leave a change pending in every plan.
    const web = service('web', {
        // Refuses settings the server would not start with, while the old server still runs.
        preDeploy: 'bun apps/server/scripts/check-config.ts',
        healthcheck: '/health',
        healthcheckTimeout: 120,
        deploy: { preDeployTimeoutSeconds: 60, restartPolicyType: 'ON_FAILURE', restartPolicyMaxRetries: 10 },
        replicas: { ams: 1 },
        domains: [{ domain: 'tendon.oryks.org', port: 8080 }],
        volumeMounts: { '/data': data },
    });

    // Variables stay in Railway: this file neither reads nor changes them.
    return project('tendonai', { variables: { managed: false }, resources: [web, data] });
});
