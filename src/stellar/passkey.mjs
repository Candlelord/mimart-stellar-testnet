import {Keypair, Networks, Operation, StrKey, TransactionBuilder, rpc, xdr} from '@stellar/stellar-sdk';

const rpcURL = 'https://soroban-testnet.stellar.org';
export function passkeyConfig(env) {
  if (!env.STELLAR_TESTNET_PASSKEY_SPONSOR) return null;
  if (!/^[a-f0-9]{64}$/.test(env.STELLAR_TESTNET_ACCOUNT_WASM || '') ||
      !StrKey.isValidContract(env.STELLAR_TESTNET_PASSKEY_VERIFIER || '')) {
    throw new Error('Set a Stellar Testnet smart-account WASM hash and WebAuthn verifier address.');
  }
  return {
    accountWasm:env.STELLAR_TESTNET_ACCOUNT_WASM,
    verifier:env.STELLAR_TESTNET_PASSKEY_VERIFIER,
    key:Keypair.fromSecret(env.STELLAR_TESTNET_PASSKEY_SPONSOR),
  };
}

export function deploymentOperation(payload,config) {
  if (typeof payload?.func !== 'string' || !Array.isArray(payload.auth) ||
      payload.auth.length !== 1 || typeof payload.auth[0] !== 'string') {
    throw new Error('Invalid Stellar deployment payload.');
  }
  const func = xdr.HostFunction.fromXdr(payload.func,'base64');
  if (func.type !== 'hostFunctionTypeCreateContractV2') throw new Error('Only smart account deployments are sponsored.');
  const args = func.createContractV2;
  const executable = args.executable;
  if (executable.type !== 'contractExecutableWasm' ||
      Buffer.from(executable.wasmHash.toXdrObject()).toString('hex') !== config.accountWasm ||
      args.contractIdPreimage.type !== 'contractIdPreimageFromAddress') {
    throw new Error('This smart account implementation is not enabled.');
  }
  const auth = xdr.SorobanAuthorizationEntry.fromXdr(payload.auth[0],'base64');
  const root = auth.rootInvocation;
  if (auth.credentials.type !== 'sorobanCredentialsAddress' ||
      root.subInvocations.length !== 0 ||
      root.function.type !== 'sorobanAuthorizedFunctionTypeCreateContractV2HostFn' ||
      !Buffer.from(root.function.createContractV2HostFn.toXdr()).equals(Buffer.from(args.toXdr()))) {
    throw new Error('Invalid authorization for smart account deployment.');
  }
  return Operation.invokeHostFunction({func,auth:[auth]});
}

export async function sponsorDeployment(operation,key) {
  const server = new rpc.Server(rpcURL,{timeout:8000});
  const source = await server.getAccount(key.publicKey());
  const draft = new TransactionBuilder(source,{fee:'1000',networkPassphrase:Networks.TESTNET})
    .addOperation(operation).setTimeout(90).build();
  const tx = await server.prepareTransaction(draft);
  if (BigInt(tx.fee) > 2_000_000n) throw new Error('Deployment exceeds the testnet fee limit.');
  tx.sign(key);
  const result = await server.sendTransaction(tx);
  if (!['PENDING','DUPLICATE'].includes(result.status)) throw new Error('Stellar did not accept this deployment.');
  return Buffer.from(tx.hash()).toString('hex');
}

export async function deploymentStatus(hash) {
  const server = new rpc.Server(rpcURL,{timeout:8000});
  const result = await server.getTransaction(hash);
  if (result.status !== 'SUCCESS') return {status:result.status};
  const address = result.returnValue?.address;
  if (address?.type !== 'scAddressTypeContract') throw new Error('Stellar did not return a contract address.');
  return {status:'SUCCESS',account:StrKey.encodeContract(address.contractId.toXdrObject())};
}
