import { defineBackend } from '@aws-amplify/backend';
import { RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpUserPoolAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import { postConfirmation } from './auth/post-confirmation/resource';
import { auth } from './auth/resource';
import { attendanceFn } from './functions/attendance/resource';
import { faceFn } from './functions/face/resource';
import { meFn } from './functions/me/resource';
import { sessionsFn } from './functions/sessions/resource';

const backend = defineBackend({
  auth,
  postConfirmation,
  meFn,
  sessionsFn,
  faceFn,
  attendanceFn,
});

// Disable unauthenticated guest access in Cognito Identity Pool.
const { cfnIdentityPool } = backend.auth.resources.cfnResources;
cfnIdentityPool.allowUnauthenticatedIdentities = false;

// Grant PostConfirmation trigger least-privilege access to add new sign-ups to 'students'
// without referencing userPool.userPoolArn directly (avoids CFN circular dependency with UserPool trigger).
const authStack = Stack.of(backend.auth.resources.userPool);
backend.postConfirmation.resources.lambda.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ['cognito-idp:AdminAddUserToGroup'],
    resources: [`arn:aws:cognito-idp:${authStack.region}:${authStack.account}:userpool/${authStack.region}_*`],
  })
);

// DynamoDB tables stack
const dataStack = backend.createStack('GatePassDataStack');
const collectionId = 'gatepass-faces';

const usersTable = new dynamodb.Table(dataStack, 'UsersTable', {
  partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
  billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
  encryption: dynamodb.TableEncryption.AWS_MANAGED,
  pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
  removalPolicy: RemovalPolicy.DESTROY,
});
usersTable.addGlobalSecondaryIndex({
  indexName: 'ByEmail',
  partitionKey: { name: 'email', type: dynamodb.AttributeType.STRING },
  projectionType: dynamodb.ProjectionType.ALL,
});
usersTable.addGlobalSecondaryIndex({
  indexName: 'ByEnrollmentApproval',
  partitionKey: { name: 'enrollmentApprovalStatus', type: dynamodb.AttributeType.STRING },
  sortKey: { name: 'updatedAt', type: dynamodb.AttributeType.STRING },
  projectionType: dynamodb.ProjectionType.ALL,
});

const sessionsTable = new dynamodb.Table(dataStack, 'SessionsTable', {
  partitionKey: { name: 'sessionId', type: dynamodb.AttributeType.STRING },
  billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
  encryption: dynamodb.TableEncryption.AWS_MANAGED,
  pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
  removalPolicy: RemovalPolicy.DESTROY,
});
sessionsTable.addGlobalSecondaryIndex({
  indexName: 'ByStatusStartedAt',
  partitionKey: { name: 'status', type: dynamodb.AttributeType.STRING },
  sortKey: { name: 'startedAt', type: dynamodb.AttributeType.STRING },
  projectionType: dynamodb.ProjectionType.ALL,
});
sessionsTable.addGlobalSecondaryIndex({
  indexName: 'ByTeacherStartedAt',
  partitionKey: { name: 'teacherId', type: dynamodb.AttributeType.STRING },
  sortKey: { name: 'startedAt', type: dynamodb.AttributeType.STRING },
  projectionType: dynamodb.ProjectionType.ALL,
});

const attendanceTable = new dynamodb.Table(dataStack, 'AttendanceTable', {
  partitionKey: { name: 'sessionId', type: dynamodb.AttributeType.STRING },
  sortKey: { name: 'studentId', type: dynamodb.AttributeType.STRING },
  billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
  encryption: dynamodb.TableEncryption.AWS_MANAGED,
  pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
  removalPolicy: RemovalPolicy.DESTROY,
});
attendanceTable.addGlobalSecondaryIndex({
  indexName: 'ByStudentCheckedInAt',
  partitionKey: { name: 'studentId', type: dynamodb.AttributeType.STRING },
  sortKey: { name: 'checkedInAt', type: dynamodb.AttributeType.STRING },
  projectionType: dynamodb.ProjectionType.ALL,
});

const livenessTable = new dynamodb.Table(dataStack, 'LivenessSessionsTable', {
  partitionKey: { name: 'livenessSessionId', type: dynamodb.AttributeType.STRING },
  billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
  encryption: dynamodb.TableEncryption.AWS_MANAGED,
  timeToLiveAttribute: 'ttl',
  removalPolicy: RemovalPolicy.DESTROY,
});

// Least-privilege grants and environment variables per Lambda
const meLambda = backend.meFn.resources.lambda;
usersTable.grantReadWriteData(meLambda);
backend.meFn.addEnvironment('USERS_TABLE_NAME', usersTable.tableName);

const sessionsLambda = backend.sessionsFn.resources.lambda;
sessionsTable.grantReadWriteData(sessionsLambda);
backend.sessionsFn.addEnvironment('SESSIONS_TABLE_NAME', sessionsTable.tableName);

const faceLambda = backend.faceFn.resources.lambda;
const faceStack = Stack.of(faceLambda);
const collectionArn = `arn:aws:rekognition:${faceStack.region}:${faceStack.account}:collection/${collectionId}`;
usersTable.grantReadWriteData(faceLambda);
livenessTable.grantReadWriteData(faceLambda);
sessionsTable.grantReadData(faceLambda);
faceLambda.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ['rekognition:DetectFaces'],
    resources: ['*'],
  })
);
faceLambda.addToRolePolicy(
  new iam.PolicyStatement({
    actions: [
      'rekognition:CreateCollection',
      'rekognition:DescribeCollection',
      'rekognition:IndexFaces',
      'rekognition:DeleteFaces',
    ],
    resources: [collectionArn],
  })
);
backend.faceFn.addEnvironment('USERS_TABLE_NAME', usersTable.tableName);
backend.faceFn.addEnvironment('LIVENESS_TABLE_NAME', livenessTable.tableName);
backend.faceFn.addEnvironment('SESSIONS_TABLE_NAME', sessionsTable.tableName);
backend.faceFn.addEnvironment('REKOGNITION_COLLECTION_ID', collectionId);

const attendanceLambda = backend.attendanceFn.resources.lambda;
const attendanceStack = Stack.of(attendanceLambda);
const attendanceCollectionArn = `arn:aws:rekognition:${attendanceStack.region}:${attendanceStack.account}:collection/${collectionId}`;
sessionsTable.grantReadWriteData(attendanceLambda);
usersTable.grantReadData(attendanceLambda);
livenessTable.grantReadWriteData(attendanceLambda);
attendanceTable.grantReadWriteData(attendanceLambda);
attendanceLambda.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ['rekognition:DetectFaces'],
    resources: ['*'],
  })
);
attendanceLambda.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ['rekognition:SearchFacesByImage'],
    resources: [attendanceCollectionArn],
  })
);
backend.attendanceFn.addEnvironment('SESSIONS_TABLE_NAME', sessionsTable.tableName);
backend.attendanceFn.addEnvironment('USERS_TABLE_NAME', usersTable.tableName);
backend.attendanceFn.addEnvironment('LIVENESS_TABLE_NAME', livenessTable.tableName);
backend.attendanceFn.addEnvironment('ATTENDANCE_TABLE_NAME', attendanceTable.tableName);
backend.attendanceFn.addEnvironment('REKOGNITION_COLLECTION_ID', collectionId);

// HTTP API v2 with Cognito User Pool Authorizer, throttling, CORS, and encrypted access logs
const apiStack = backend.createStack('GatePassApiStack');
const { userPool, userPoolClient } = backend.auth.resources;

const allowedOrigins = ['http://localhost:5173', 'http://localhost:4173'];
if (process.env.AWS_APP_ID && process.env.AWS_BRANCH) {
  allowedOrigins.push(`https://${process.env.AWS_BRANCH}.${process.env.AWS_APP_ID}.amplifyapp.com`);
}
if (process.env.FRONTEND_ORIGIN) {
  allowedOrigins.push(process.env.FRONTEND_ORIGIN);
}

const logKey = new kms.Key(apiStack, 'GatePassApiLogKey', {
  enableKeyRotation: true,
  removalPolicy: RemovalPolicy.DESTROY,
});
logKey.addToResourcePolicy(
  new iam.PolicyStatement({
    principals: [new iam.ServicePrincipal(`logs.${apiStack.region}.amazonaws.com`)],
    actions: [
      'kms:Encrypt*',
      'kms:Decrypt*',
      'kms:ReEncrypt*',
      'kms:GenerateDataKey*',
      'kms:Describe*',
    ],
    resources: ['*'],
    conditions: {
      ArnLike: {
        'kms:EncryptionContext:aws:logs:arn': `arn:aws:logs:${apiStack.region}:${apiStack.account}:log-group:*`,
      },
    },
  })
);

const apiAccessLogs = new logs.LogGroup(apiStack, 'GatePassApiAccessLogs', {
  encryptionKey: logKey,
  retention: logs.RetentionDays.THREE_MONTHS,
  removalPolicy: RemovalPolicy.DESTROY,
});

const httpApi = new apigwv2.HttpApi(apiStack, 'GatePassHttpApi', {
  apiName: 'gatepass-http-api',
  corsPreflight: {
    allowOrigins: allowedOrigins,
    allowMethods: [
      apigwv2.CorsHttpMethod.GET,
      apigwv2.CorsHttpMethod.POST,
      apigwv2.CorsHttpMethod.PATCH,
      apigwv2.CorsHttpMethod.DELETE,
      apigwv2.CorsHttpMethod.OPTIONS,
    ],
    allowHeaders: ['authorization', 'content-type'],
  },
  defaultAuthorizer: new HttpUserPoolAuthorizer('GatePassUserPoolAuthorizer', userPool, {
    userPoolClients: [userPoolClient],
  }),
});

const stage = httpApi.defaultStage?.node.defaultChild as apigwv2.CfnStage;
stage.defaultRouteSettings = {
  throttlingRateLimit: 50,
  throttlingBurstLimit: 100,
};
stage.accessLogSettings = {
  destinationArn: apiAccessLogs.logGroupArn,
  format: JSON.stringify({
    requestId: '$context.requestId',
    ip: '$context.identity.sourceIp',
    routeKey: '$context.routeKey',
    status: '$context.status',
    latency: '$context.responseLatency',
  }),
};

const meIntegration = new HttpLambdaIntegration('MeIntegration', meLambda);
const sessionsIntegration = new HttpLambdaIntegration('SessionsIntegration', sessionsLambda);
const faceIntegration = new HttpLambdaIntegration('FaceIntegration', faceLambda);
const attendanceIntegration = new HttpLambdaIntegration('AttendanceIntegration', attendanceLambda);

httpApi.addRoutes({ path: '/me', methods: [apigwv2.HttpMethod.GET], integration: meIntegration });

httpApi.addRoutes({
  path: '/sessions',
  methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
  integration: sessionsIntegration,
});
httpApi.addRoutes({
  path: '/sessions/active',
  methods: [apigwv2.HttpMethod.GET],
  integration: sessionsIntegration,
});
httpApi.addRoutes({
  path: '/sessions/{sessionId}/qr',
  methods: [apigwv2.HttpMethod.GET],
  integration: sessionsIntegration,
});
httpApi.addRoutes({
  path: '/sessions/{sessionId}/end',
  methods: [apigwv2.HttpMethod.POST],
  integration: sessionsIntegration,
});
httpApi.addRoutes({
  path: '/sessions/{sessionId}/demo-mode',
  methods: [apigwv2.HttpMethod.PATCH],
  integration: sessionsIntegration,
});
httpApi.addRoutes({
  path: '/sessions/{sessionId}/headcount',
  methods: [apigwv2.HttpMethod.PATCH],
  integration: sessionsIntegration,
});

httpApi.addRoutes({
  path: '/students/me/consent',
  methods: [apigwv2.HttpMethod.POST],
  integration: faceIntegration,
});
httpApi.addRoutes({
  path: '/students/me/request-approval',
  methods: [apigwv2.HttpMethod.POST],
  integration: faceIntegration,
});
httpApi.addRoutes({
  path: '/students/pending-enrolments',
  methods: [apigwv2.HttpMethod.GET],
  integration: faceIntegration,
});
httpApi.addRoutes({
  path: '/students/{studentId}/approval',
  methods: [apigwv2.HttpMethod.POST],
  integration: faceIntegration,
});
httpApi.addRoutes({
  path: '/students/me/liveness',
  methods: [apigwv2.HttpMethod.POST],
  integration: faceIntegration,
});
httpApi.addRoutes({
  path: '/students/me/enrol',
  methods: [apigwv2.HttpMethod.POST],
  integration: faceIntegration,
});
httpApi.addRoutes({
  path: '/students/me/face',
  methods: [apigwv2.HttpMethod.DELETE],
  integration: faceIntegration,
});

httpApi.addRoutes({
  path: '/students/me/attendance',
  methods: [apigwv2.HttpMethod.GET],
  integration: attendanceIntegration,
});
httpApi.addRoutes({
  path: '/sessions/{sessionId}/checkin',
  methods: [apigwv2.HttpMethod.POST],
  integration: attendanceIntegration,
});
httpApi.addRoutes({
  path: '/sessions/{sessionId}/attendance',
  methods: [apigwv2.HttpMethod.GET],
  integration: attendanceIntegration,
});
httpApi.addRoutes({
  path: '/sessions/{sessionId}/manual',
  methods: [apigwv2.HttpMethod.POST],
  integration: attendanceIntegration,
});
httpApi.addRoutes({
  path: '/sessions/{sessionId}/revoke',
  methods: [apigwv2.HttpMethod.POST],
  integration: attendanceIntegration,
});
httpApi.addRoutes({
  path: '/sessions/{sessionId}/export',
  methods: [apigwv2.HttpMethod.GET],
  integration: attendanceIntegration,
});

backend.addOutput({
  custom: {
    apiUrl: httpApi.url!.replace(/\/$/, ''),
    region: apiStack.region,
  },
});
