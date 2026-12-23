import { lookup } from "node:dns";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";

// 每次建立连接时校验实际目标，包括虚拟主机式寻址拼入的桶名。
export const publicLookup: LookupFunction = (host, options, done) => {
    lookup(host, { ...options, all: true }, (error, addresses) => {
        if (error) return done(error, "");
        if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== "unicast")) {
            return done(new Error("服务地址需解析至公网"), "");
        }
        if (options.all) return done(null, addresses);
        done(null, addresses[0].address, addresses[0].family);
    });
};
