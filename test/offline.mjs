// Fail before DNS or TCP, even if an SDK switches HTTP transports.
import { Socket } from "node:net";
Socket.prototype.connect = function () {
  throw new Error("Offline test blocked a connection");
};
