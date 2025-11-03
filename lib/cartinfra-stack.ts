import * as rds from "aws-cdk-lib/aws-rds"
import * as cdk from "aws-cdk-lib"
import * as ec2 from "aws-cdk-lib/aws-ec2"
import * as lambdaNodejs from "aws-cdk-lib/aws-lambda-nodejs"
import * as lambda from "aws-cdk-lib/aws-lambda"
import * as iam from "aws-cdk-lib/aws-iam"
import { aws_apigateway as apigateway } from "aws-cdk-lib"
import { aws_secretsmanager as secretsmanager } from "aws-cdk-lib"
import { Construct } from "constructs"
import { join } from "path"

export class CartinfraStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props)

    const DB_NAME = "cartdb"

    const dbCredentialsSecret = new secretsmanager.Secret(
      this,
      "DBCartsCreds",
      {
        secretName: "DBCartCreds",
        generateSecretString: {
          secretStringTemplate: JSON.stringify({
            username: "adminuser",
            dbname: DB_NAME,
          }),
          excludePunctuation: true,
          includeSpace: false,
          generateStringKey: "password",
        },
      }
    )

    const vpc = new ec2.Vpc(this, "MyVPC", {
      maxAzs: 2,
      subnetConfiguration: [
        {
          cidrMask: 24,
          name: "PrivateSubnet",
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
        },
      ],
    })

    const secretsManagerEndpoint = vpc.addInterfaceEndpoint(
      "SecretsManagerEndpoint",
      {
        service: ec2.InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
      }
    )

    const lambdaSecurityGroup = new ec2.SecurityGroup(
      this,
      "LambdaSecurityGroup",
      {
        vpc,
        description: "Lambda security group",
        allowAllOutbound: true,
      }
    )

    const dbSecurityGroup = new ec2.SecurityGroup(this, "DBSecurityGroup", {
      vpc,
      description: "Allow DB access",
      allowAllOutbound: true,
    })

    const dbInstance = new rds.DatabaseInstance(this, "RDSInstance", {
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.VER_15_10,
      }),
      instanceType: ec2.InstanceType.of(
        ec2.InstanceClass.BURSTABLE3,
        ec2.InstanceSize.MICRO
      ),
      vpc,
      credentials: rds.Credentials.fromSecret(dbCredentialsSecret),
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
      },
      multiAz: false,
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      allowMajorVersionUpgrade: false,
      autoMinorVersionUpgrade: true,
      backupRetention: cdk.Duration.days(7),
      deleteAutomatedBackups: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      deletionProtection: false,
      databaseName: DB_NAME,
      publiclyAccessible: false,
      securityGroups: [dbSecurityGroup],
    })

    const lambdaFunction = new lambdaNodejs.NodejsFunction(
      this,
      "CartBELambdaFunction",
      {
        runtime: lambda.Runtime.NODEJS_20_X,
        entry: join(
          __dirname,
          "..",
          "..",
          "nodejs-aws-cart-api",
          "dist",
          "main-lambda.js"
        ),
        handler: "handler",
        bundling: {
          externalModules: [
            "@nestjs/microservices",
            "class-transformer",
            "@nestjs/websockets/socket-module",
            "class-validator",
          ],
        },
        vpc,
        vpcSubnets: {
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
        },
        securityGroups: [lambdaSecurityGroup],
        environment: {
          SECRET_NAME: dbCredentialsSecret.secretName,
        },
        timeout: cdk.Duration.seconds(15),
      }
    )

    lambdaFunction.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          "logs:CreateLogGroup",
          "logs:CreateLogStream",
          "logs:PutLogEvents",
        ],
        resources: ["arn:aws:logs:*:*:*"],
      })
    )

    dbCredentialsSecret.grantRead(lambdaFunction)

    dbSecurityGroup.addIngressRule(
      lambdaSecurityGroup,
      ec2.Port.tcp(5432),
      "Allow database access"
    )

    const api = new apigateway.RestApi(this, "NestApi", {
      restApiName: "Nest Service",
      description: "This service serves a Nest.js application.",
    })

    const lambdaIntegration = new apigateway.LambdaIntegration(lambdaFunction, {
      proxy: true,
    })

    api.root.addMethod("ANY", lambdaIntegration)

    api.root.addProxy({
      defaultIntegration: lambdaIntegration,
      anyMethod: true,
    })
  }
}
