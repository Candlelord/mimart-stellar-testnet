import assert from 'node:assert/strict';
import {Keypair,StrKey,xdr} from '@stellar/stellar-sdk';
import {deploymentOperation} from '../src/stellar/passkey.mjs';
const accountWasm='12'.repeat(32);
const key=Keypair.random();
const assign=Keypair.random();
const deployer=xdr.ScAddress.scAddressTypeAccount(xdr.PublicKey.publicKeyTypeEd25519(StrKey.decodeEd25519PublicKey(assign.publicKey())));
const args=new xdr.CreateContractArgsV2({
 contractIdPreimage:xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({address:deployer,salt:new Uint8Array(32)})),
 executable:xdr.ContractExecutable.contractExecutableWasm(new xdr.Hash(Buffer.from(accountWasm,'hex'))),
 constructorArgs:[],
});
const func=xdr.HostFunction.hostFunctionTypeCreateContractV2(args);
const auth=new xdr.SorobanAuthorizationEntry({
 credentials:xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({address:deployer,nonce:1n,signatureExpirationLedger:10,signature:xdr.ScVal.scvVoid()})),
 rootInvocation:new xdr.SorobanAuthorizedInvocation({function:xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(args),subInvocations:[]}),
});
const payload={func:func.toXdr('base64'),auth:[auth.toXdr('base64')]};
assert.ok(deploymentOperation(payload,{key,accountWasm}));
assert.throws(()=>deploymentOperation(payload,{key,accountWasm:'34'.repeat(32)}),/not enabled/);
assert.throws(()=>deploymentOperation({...payload,func:xdr.HostFunction.hostFunctionTypeUploadContractWasm(Uint8Array.of(1)).toXdr('base64')},{key,accountWasm}),/Only smart account deployments/);
console.log('Sponsor accepts the configured account deployment and rejects unrelated operations.');
