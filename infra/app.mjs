import {fileURLToPath} from 'node:url';
import {
  App, Aws, Duration, Fn, RemovalPolicy, Stack, Tags, CfnOutput,
  aws_certificatemanager as acm,
  aws_cloudfront as cloudfront, aws_cloudfront_origins as origins,
  aws_ec2 as ec2, aws_iam as iam, aws_route53 as route53,
  aws_route53_targets as route53Targets,
  aws_s3 as s3, aws_s3_deployment as deployment,
} from 'aws-cdk-lib';

const app = new App();
function required(key, pattern) {
  const value = app.node.tryGetContext(key);
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new Error('Provide a valid -c ' + key + '=...');
  }
  return value;
}

const ami = required('ami', /^ami-[0-9a-f]+$/);
const zoneName = required('zoneName', /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/);
const hostedZoneId = required('hostedZoneId', /^Z[A-Z0-9]+$/);
const secretParameter = required('secretParameter', /^\/(?!aws(?:\/|$)|ssm(?:\/|$))[A-Za-z0-9_.\/-]+$/i);
const account = process.env.CDK_DEFAULT_ACCOUNT;
const region = process.env.CDK_DEFAULT_REGION;
if (!account || !region) {
  throw new Error('Configure an AWS account and default Region for CDK.');
}

const certificateStack = new Stack(app, 'ObservatoryCertificate', {
  env: {account, region: 'us-east-1'},
  crossRegionReferences: true,
});
const certificateZone = route53.HostedZone.fromHostedZoneAttributes(
  certificateStack, 'Zone', {hostedZoneId, zoneName},
);
const certificate = new acm.Certificate(certificateStack, 'DashboardCertificate', {
  domainName: zoneName,
  validation: acm.CertificateValidation.fromDns(certificateZone),
});

class ObservatoryStack extends Stack {
  get availabilityZones() {
    // Preserve the existing subnet's CloudFormation-selected availability zone.
    return [Fn.select(0, Fn.getAzs())];
  }
}

const stack = new ObservatoryStack(app, 'Observatory', {env: {account, region}, crossRegionReferences: true});
Tags.of(app).add('Project', 'Observatory');
const zone = route53.HostedZone.fromHostedZoneAttributes(stack, 'Zone', {hostedZoneId, zoneName});
const vpc = new ec2.Vpc(stack, 'Network', {
  maxAzs: 1,
  natGateways: 0,
  subnetConfiguration: [{name: 'Public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24}],
});
const network = new ec2.SecurityGroup(stack, 'ListenerSecurityGroup', {vpc});
network.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(8443), 'TLS probe and report connections');

const privateBucket = {
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
  encryption: s3.BucketEncryption.S3_MANAGED,
  enforceSSL: true,
};
const telemetry = new s3.Bucket(stack, 'Telemetry', {
  ...privateBucket,
  removalPolicy: RemovalPolicy.RETAIN,
  lifecycleRules: [{prefix: 'telemetry/hours/', expiration: Duration.days(90)}],
});
const site = new s3.Bucket(stack, 'Website', privateBucket);
const role = new iam.Role(stack, 'ListenerRole', {assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com')});
role.addToPolicy(new iam.PolicyStatement({
  actions: ['ssm:GetParameter'],
  resources: [stack.formatArn({
    service: 'ssm', region: Aws.REGION, account: Aws.ACCOUNT_ID,
    resource: 'parameter', resourceName: secretParameter.slice(1),
  })],
}));
role.addToPolicy(new iam.PolicyStatement({
  actions: ['s3:GetObject', 's3:PutObject'],
  resources: [telemetry.arnForObjects('telemetry/*')],
}));
role.addToPolicy(new iam.PolicyStatement({
  actions: ['s3:ListBucket'],
  resources: [telemetry.bucketArn],
}));
const profile = new iam.CfnInstanceProfile(stack, 'ListenerProfile', {roles: [role.roleName]});

const launch = new ec2.CfnLaunchTemplate(stack, 'ListenerLaunchTemplate', {
  launchTemplateData: {
    imageId: ami,
    instanceType: 't3.micro',
    creditSpecification: {cpuCredits: 'standard'},
    iamInstanceProfile: {arn: profile.attrArn},
    metadataOptions: {httpTokens: 'required', httpEndpoint: 'enabled', httpPutResponseHopLimit: 1},
    networkInterfaces: [{
      deviceIndex: 0,
      associatePublicIpAddress: true,
      groups: [network.securityGroupId],
      subnetId: vpc.publicSubnets[0].subnetId,
    }],
    blockDeviceMappings: [{
      deviceName: '/dev/xvda',
      ebs: {encrypted: true, deleteOnTermination: true, volumeType: 'gp3', volumeSize: 8},
    }],
    userData: Fn.base64(stack.toJsonString({
      region: Aws.REGION,
      bucket: telemetry.bucketName,
      secretParameter,
    })),
  },
});
const instance = new ec2.CfnInstance(stack, 'Listener', {
  launchTemplate: {launchTemplateId: launch.ref, version: launch.attrLatestVersionNumber},
  tags: [{key: 'Name', value: 'Observatory listener'}],
});
instance.node.addDependency(vpc.internetConnectivityEstablished);
const address = new ec2.CfnEIP(stack, 'ListenerAddress', {domain: 'vpc'});
new ec2.CfnEIPAssociation(stack, 'AttachAddress', {allocationId: address.attrAllocationId, instanceId: instance.ref});
const probe = new route53.ARecord(stack, 'ProbeDNS', {
  zone,
  recordName: 'probe',
  ttl: Duration.seconds(60),
  target: route53.RecordTarget.fromIpAddresses(address.ref),
});

const policy = new cloudfront.CachePolicy(stack, 'TelemetryCache', {
  minTtl: Duration.seconds(0), defaultTtl: Duration.seconds(15), maxTtl: Duration.seconds(30),
  enableAcceptEncodingBrotli: true, enableAcceptEncodingGzip: true,
});
const distribution = new cloudfront.Distribution(stack, 'Distribution', {
  certificate,
  domainNames: [zoneName],
  enableIpv6: true,
  minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
  defaultRootObject: 'index.html',
  defaultBehavior: {
    origin: origins.S3BucketOrigin.withOriginAccessControl(site),
    viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
    responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
    compress: true,
  },
  additionalBehaviors: {
    'telemetry/*': {
      origin: origins.S3BucketOrigin.withOriginAccessControl(telemetry),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
      cachePolicy: policy,
      compress: true,
    },
  },
  errorResponses: [{httpStatus: 404, ttl: Duration.seconds(5)}],
});
const dashboardTarget = route53.RecordTarget.fromAlias(new route53Targets.CloudFrontTarget(distribution));
new route53.ARecord(stack, 'DashboardIPv4', {zone, target: dashboardTarget});
new route53.AaaaRecord(stack, 'DashboardIPv6', {zone, target: dashboardTarget});
telemetry.addToResourcePolicy(new iam.PolicyStatement({
  principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
  actions: ['s3:ListBucket'],
  resources: [telemetry.bucketArn],
  conditions: {StringEquals: {'AWS:SourceArn': stack.formatArn({
    service: 'cloudfront', region: '', resource: 'distribution', resourceName: distribution.distributionId,
  })}},
}));
new deployment.BucketDeployment(stack, 'DeployWebsite', {
  sources: [deployment.Source.asset(fileURLToPath(new URL('../web/', import.meta.url)))],
  destinationBucket: site,
  distribution,
  distributionPaths: ['/*'],
  cacheControl: [deployment.CacheControl.maxAge(Duration.minutes(5))],
});
new CfnOutput(stack, 'ProbeEndpoint', {value: 'probe.' + zoneName + ':8443'});
new CfnOutput(stack, 'ProbeDNSName', {value: probe.domainName});
new CfnOutput(stack, 'Dashboard', {value: 'https://' + zoneName});
new CfnOutput(stack, 'TelemetryBucket', {value: telemetry.bucketName});
