# partybox
ergasia plhroforiaka systhmata dioikhshs 

A local multiplayer party-game starter with a separate host display and phone controller. The host opens a room; players join from the mobile page with a name and the four-letter code. Player joins and disconnects update the host in real time.

## Setup

Requires Node.js 18 or newer. From this project directory:

```bash
npm install
npm start
```

Open the host screen at port `3000`. In GitHub Codespaces, set port `3000` visibility to **Public** in the Ports panel if players will join without signing into your GitHub account; the QR code uses the Codespaces forwarded HTTPS URL. For a local computer, open the host using its LAN IP, keep phones on the same Wi-Fi, and allow port `3000` through the firewall. `http://localhost:3000` is suitable only for testing on the host computer.

To bootstrap the same dependencies in an empty directory, run `npm init -y`, `npm install express socket.io qrcode`, and `npm pkg set scripts.start="node server.js"` before adding the files below.

Tailwind CSS and fonts are loaded from CDNs and require internet access. QR codes are generated locally by the server.

## Structure

```text
partybox/
├── package.json
├── server.js
├── README.md
└── public/
	├── host.html
	└── mobile.html
```
