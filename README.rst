.. image:: browser/extension/icons/icon-128.png
   :width: 80
   :alt: Fetch by N7 logo

Fetch by N7 Download Manager
============================

Use two internet connections for one download. Fetch by N7 splits supported files across two Windows network adapters and shows how much each connection contributes.

`Download for Windows x64 <https://github.com/Nawanshu07/FetchN7-Download-Manager/releases/latest/download/FetchN7-Setup-x64.exe>`_  ·  `Release notes and checksums <https://github.com/Nawanshu07/FetchN7-Download-Manager/releases/latest>`_  ·  `Report a problem <https://github.com/Nawanshu07/FetchN7-Download-Manager/issues/new/choose>`_

.. image:: docs/images/queue.png
   :alt: Fetch by N7 in dark mode showing active downloads, a paused archive and completed files

Get started
-----------

1. Run **FetchN7-Setup-x64.exe** on Windows 10 or 11. The installer includes the desktop runtime. No separate Python or .NET installation is required.
2. To capture downloads from Chrome or Edge, keep **Capture downloads** selected. In the wizard, copy the extension folder path and open your browser's Extensions page.
3. Enable **Developer mode**, choose **Load unpacked**, and select the copied folder. Open Fetch by N7 from the browser toolbar and check for **Desktop connection ready**.

**Upgrading from XDownload?** Run the new installer over your existing copy. Reload the extension on the Extensions page and refresh open tabs. The existing queue and settings stay in place.

A smaller window for each download
----------------------------------

Click a file in your browser, review the filename and destination, then choose **Download**. Close the progress window to keep the transfer running in the background. The **Connections** tab shows the bytes received on each adapter.

|transfer| |connections|

.. |transfer| image:: docs/images/transfer.png
   :width: 48%
   :alt: Compact window showing speed, remaining time and pause controls

.. |connections| image:: docs/images/connections.png
   :width: 48%
   :alt: Wi-Fi and Ethernet contributions to the same download

*Screenshots use sample files and transfer rates.*

Using two connections
---------------------

In **New download**, paste a direct file link and select up to two adapters under **Connections**. For example, use home Ethernet and a phone tethered over USB with mobile data. Check your data allowance before using a metered connection.

The server must support byte ranges and provide a stable file identifier. Fetch by N7 can fall back to a single stream. Two adapters on the same router may share a bandwidth limit. Speed gains depend on the source and available bandwidth.

Browser download support
-------------------------

- **Chrome and Edge** can capture eligible HTTP and HTTPS downloads. Files generated in a page or restricted to a browser session can stay in the browser after confirmation.
- **GoFile** uses the active browser session for supported links. No separate connection step is needed.
- **Audio and video files** work through a site's ordinary download action. Fetch by N7 does not add player overlays or extract streams.
- **Pause and resume** depend on server support. Segmented transfers restart when resumed.

Queue controls
--------------

Click a row to select a download. The toolbar can pause, resume, remove or open the containing folder for that entry. Double-click a row or use the three-dot button for details. Press **Escape** to return to bulk controls.

Press **Delete** or click the trash icon to remove a selected entry. Fetch by N7 asks first. Removing an unfinished job discards its partial file. Completed files stay on disk. With no selection, the trash button clears completed history.

Development
-----------

See the `build and contribution guide <CONTRIBUTING.rst>`_ for setup, tests and the project layout. The Windows installer is distributed through `GitHub Releases <https://github.com/Nawanshu07/FetchN7-Download-Manager/releases>`_.

License
-------

Fetch by N7 is distributed under the `MIT License <LICENSE>`_. Third-party components retain their respective licenses.
