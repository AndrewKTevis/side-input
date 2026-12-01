# Side Input

[English](../README.md) | [中文版](README.zh-CN.md) | **Deutsch**

Schick Screenshots und interaktive Seiten von deinem lokalen Coding-Agenten auf dein iPad. Du kannst einen Screenshot mit dem Stift markieren, eine Website-Oberfläche prüfen oder eine Touch-Interaktion ausprobieren. Der Agent kann die Seite und ihre Bedienelemente für jede Aufgabe selbst gestalten. Side Input macht die Zusammenarbeit mit deinem Agenten effizienter und angenehmer. Auch ohne Grafiktablett kannst du deinem Agenten ganz einfach handschriftliche Anmerkungen schicken.

![Ein Coding-Agent schickt eine Seite zum Markieren an ein iPad.](assets/side-input-workflow.webp)

## Installation

Kopiere den passenden Auftrag in den Chat, damit dein Agent Side Input installiert.

**Für dieses Projekt**

```text
Richte Side Input nach der Anleitung in diesem Repository für das aktuelle Projekt ein und öffne eine Zeichenfläche zum Testen. https://github.com/AndrewKTevis/side-input
```

**Für das Benutzerkonto**

```text
Richte Side Input nach der Anleitung in diesem Repository für mein Benutzerkonto ein, damit ich es in mehreren Projekten nutzen kann, und öffne eine Zeichenfläche zum Testen. https://github.com/AndrewKTevis/side-input
```

Side Input ist ein kleines lokales Werkzeug und läuft mit Node.js ab Version 22 direkt aus dem Quellcode. Ein Agent, der auf deinem Computer Befehle ausführen kann, kann der Installationsanleitung folgen. Codex und andere lokale Agenten können stdio MCP oder das Node-SDK nutzen.

[Installationsanleitung](AGENT_INSTALL.md)

## Auf dem iPad nutzen

1. Bitte deinen Agenten, mit Side Input einen Screenshot, einen Entwurf oder eine interaktive Seite an dein iPad zu senden.
2. Verbinde das iPad und den Computer mit demselben lokalen Netzwerk. Öffne auf dem iPad den Aufgabenlink oder scanne den QR-Code.
3. Markiere die Seite oder probiere die Interaktion aus. Tippe auf **Send** und bitte den Agenten im ursprünglichen Chat, das Ergebnis abzurufen.

Die Oberfläche ist auf Englisch und Chinesisch verfügbar.

Touch-Eingaben und kompatible Stifte sollten auch unter Android funktionieren. Android wurde bisher nicht getestet.

[Beispiele](../examples/README.md) | [API](API.md) | [Eigene Seiten](CUSTOM_APPS.md) | [Getestete Setups](VERIFICATION.md)

[Hinweise zur QR-Code-Bibliothek](../vendor/qrcode/NOTICE.md) | [Schriftlizenz](../public/fonts/Roboto-OFL.txt)
