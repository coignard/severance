import lodash from 'lodash';
import dgram from 'node:dgram';
import dns from 'node:dns';
import net from 'node:net';

const { isFunction, mapValues, pickBy } = lodash;

function refuse(): never {
  throw new Error('Severance never connects to a network');
}

net.Socket.prototype.connect = refuse;
net.Server.prototype.listen = refuse;
dgram.Socket.prototype.bind = refuse;
for (const resolver of [dns, dns.promises]) {
  Object.assign(
    resolver,
    mapValues(pickBy(resolver, isFunction), () => refuse)
  );
}
